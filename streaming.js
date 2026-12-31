'use strict';

// Streaming fence tokenization and cancellation.
//
// The Semalume Rust core's streaming semantic-token API is tracked in
// semalume-rs#145 and is not exposed by the wasm binding yet. This module
// therefore implements the streaming fence state machine over the existing
// snapshot tokenizer surface: on each committed fence prefix it calls the
// highlighter's `codeToTokensSync` / `renderTokensHtml` (which call
// `Runtime.tokenize` / `Runtime.presentJson`). Snapshots are therefore
// token-identical to full-document highlighting by construction. When the
// core streaming API lands in the wasm binding, only `FenceStream._computeContent`
// needs to switch engines; the event, snapshot, and cancellation surface stays
// unchanged.

const { SemalumeError, ValidationError, InputError } = require('./bundle.js');
const {
  SemalumeHighlighter,
  renderTokensHtml,
} = require('./highlighter.js');

class CancelledError extends SemalumeError {
  constructor(message = 'operation cancelled', options = {}) {
    super(message, { code: 'cancelled', ...options });
    this.name = 'CancelledError';
    this.reason = options.reason !== undefined ? options.reason : options.details && options.details.reason;
  }
}

class CancellationToken {
  constructor() {
    this._cancelled = false;
    this._reason = undefined;
    this._listeners = [];
  }

  get cancelled() {
    return this._cancelled;
  }

  get isCancelled() {
    return this._cancelled;
  }

  get reason() {
    return this._reason;
  }

  cancel(reason) {
    if (this._cancelled) return false;
    this._cancelled = true;
    this._reason = reason;
    const listeners = this._listeners.slice();
    this._listeners = [];
    for (const listener of listeners) {
      try {
        listener(reason);
      } catch (_error) {
        // Listener failures must not prevent other cancellation observers.
      }
    }
    return true;
  }

  onCancel(listener) {
    if (typeof listener !== 'function') throw new TypeError('onCancel listener must be a function');
    if (this._cancelled) {
      listener(this._reason);
      return () => {};
    }
    this._listeners.push(listener);
    return () => {
      const index = this._listeners.indexOf(listener);
      if (index >= 0) this._listeners.splice(index, 1);
    };
  }

  throwIfCancelled() {
    if (this._cancelled) {
      throw new CancelledError(this._reason !== undefined ? `cancelled: ${this._reason}` : 'operation cancelled', {
        reason: this._reason,
        details: { reason: this._reason },
      });
    }
  }

  static from(source) {
    if (source === undefined || source === null) return null;
    if (source instanceof CancellationToken) return source;
    if (typeof source === 'boolean') {
      if (source) {
        const token = new CancellationToken();
        token.cancel('cancelled');
        return token;
      }
      return null;
    }
    if (typeof source === 'object' && typeof source.addEventListener === 'function' && 'aborted' in source) {
      const token = new CancellationToken();
      if (source.aborted) {
        token.cancel(source.reason);
      } else {
        source.addEventListener('abort', () => token.cancel(source.reason), { once: true });
      }
      return token;
    }
    if (
      typeof source === 'object' &&
      typeof source.onCancel === 'function' &&
      typeof source.cancel === 'function' &&
      'cancelled' in source
    ) {
      return source;
    }
    throw new TypeError('cancellation source must be a CancellationToken or AbortSignal');
  }
}

function createCancellationToken() {
  return new CancellationToken();
}

const MAX_FENCE_INDENT = 3;
const FENCE_CHARS = new Set(['`', '~']);

function stripTrailingCR(line) {
  return line.endsWith('\r') ? line.slice(0, -1) : line;
}

function splitInfoString(info) {
  const trimmed = String(info || '').trim();
  if (trimmed.length === 0) return { info: '', infoLanguage: '', meta: '' };
  const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(trimmed);
  return {
    info: trimmed,
    infoLanguage: match ? match[1] : trimmed,
    meta: match && match[2] ? match[2].trim() : '',
  };
}

function parseFenceOpenerLine(line) {
  const text = stripTrailingCR(line);
  let index = 0;
  while (index < text.length && text[index] === ' ' && index <= MAX_FENCE_INDENT) index += 1;
  if (index > MAX_FENCE_INDENT) return null;
  const char = text[index];
  if (!FENCE_CHARS.has(char)) return null;
  let end = index;
  while (end < text.length && text[end] === char) end += 1;
  const length = end - index;
  if (length < 3) return null;
  const info = text.slice(end).trim();
  if (char === '`' && info.includes('`')) return null;
  return { char, length, info, indent: index };
}

function isClosingFenceLine(line, char, minLength) {
  const text = stripTrailingCR(line);
  let index = 0;
  while (index < text.length && text[index] === ' ' && index <= MAX_FENCE_INDENT) index += 1;
  if (index > MAX_FENCE_INDENT) return false;
  let end = index;
  while (end < text.length && text[end] === char) end += 1;
  if (end - index < minLength) return false;
  for (let k = end; k < text.length; k += 1) {
    if (text[k] !== ' ' && text[k] !== '\t') return false;
  }
  return true;
}

function couldBeClosingPrefix(line, char, minLength) {
  if (line.length === 0) return true;
  if (line.endsWith('\r')) {
    return couldBeClosingPrefix(line.slice(0, -1), char, minLength);
  }
  let index = 0;
  while (index < line.length && line[index] === ' ' && index <= MAX_FENCE_INDENT) index += 1;
  if (index > MAX_FENCE_INDENT) return false;
  if (index === line.length) return true;
  if (line[index] !== char) return false;
  let end = index;
  while (end < line.length && line[end] === char) end += 1;
  if (end === line.length) return true;
  if (end - index < minLength) return false;
  for (let k = end; k < line.length; k += 1) {
    if (line[k] !== ' ' && line[k] !== '\t') return false;
  }
  return true;
}

function publicFence(fence, complete, closed) {
  return {
    index: fence.index,
    info: fence.info,
    infoLanguage: fence.infoLanguage,
    meta: fence.meta,
    language: fence.language,
    languageResolved: fence.languageResolved,
    plaintext: fence.plaintext,
    unresolvedLanguage: fence.unresolvedLanguage,
    delimiter: { char: fence.char, length: fence.length },
    startOffset: fence.startOffset,
    contentStartOffset: fence.contentStartOffset,
    code: fence.code,
    tokens: fence.flatTokens.slice(),
    lines: fence.lines.map((line) => line.slice()),
    html: fence.html,
    complete,
    closed,
    unterminated: complete ? !closed : false,
  };
}

class FenceStream {
  constructor(options = {}) {
    if (!options || typeof options !== 'object' || Array.isArray(options)) {
      throw new TypeError('createFenceStream options must be an object');
    }
    this._highlighter =
      options.highlighter instanceof SemalumeHighlighter
        ? options.highlighter
        : new SemalumeHighlighter(options);
    this._highlightOptions = {};
    for (const key of ['theme', 'vocabulary', 'profile', 'entry']) {
      if (options[key] !== undefined) this._highlightOptions[key] = options[key];
    }
    this._defaultLanguage = options.defaultLanguage;
    this._onEvent = typeof options.onEvent === 'function' ? options.onEvent : null;
    this._recordEvents = options.recordEvents !== false;
    this.events = [];
    this.fences = [];
    this.text = '';
    this._pendingOpener = '';
    this._pendingLine = '';
    this._current = null;
    this._state = 'outside';
    this._position = 0;
    this._ended = false;
    this._cancelReason = undefined;
    this._fenceCount = 0;
    this._cancelSource = options.token || options.cancellationToken || options.signal || null;
    const provided = CancellationToken.from(this._cancelSource);
    this.token = provided || new CancellationToken();
    this._unsubscribe = this.token.onCancel((reason) => {
      this._markCancelled(reason);
    });
    if (this.token.cancelled) this._markCancelled(this.token.reason);
  }

  get cancelled() {
    return this.token.cancelled;
  }

  get isCancelled() {
    return this.token.cancelled;
  }

  get cancelReason() {
    return this._cancelReason;
  }

  get state() {
    return this.token.cancelled ? 'cancelled' : this._ended ? 'ended' : this._state;
  }

  // The partial fence opener line (or partial closing line inside a fence)
  // that is being buffered until its line terminator arrives.
  get pendingInfo() {
    if (this._state === 'outside') return this._pendingOpener;
    if (this._state === 'inside') return this._pendingLine;
    return '';
  }

  get pendingOpener() {
    return this.pendingInfo;
  }

  _markCancelled(reason) {
    this._cancelReason = reason;
    this._state = 'cancelled';
  }

  cancel(reason) {
    return this.token.cancel(reason);
  }

  _emit(event, events) {
    events.push(event);
    if (this._recordEvents) this.events.push(event);
    if (this._onEvent) this._onEvent(event);
  }

  _computeContent(fence, code) {
    const lang = fence.plaintext ? 'text' : fence.language;
    const options = Object.assign({}, this._highlightOptions, { lang });
    const result = this._highlighter.codeToTokensSync(code, options);
    const html = renderTokensHtml(result, options);
    fence.lines = result.tokens;
    fence.flatTokens = result.flatTokens;
    fence.html = html;
    fence.lastCode = code;
  }

  _ensureComputed(fence, code) {
    if (fence.lastCode !== code || fence.flatTokens === null) {
      this._computeContent(fence, code);
    }
  }

  _openFence(opener, startOffset, contentStartOffset, events) {
    const parsedInfo = splitInfoString(opener.info);
    const candidate = parsedInfo.infoLanguage || this._defaultLanguage || '';
    const resolved = candidate ? this._highlighter.resolveLanguage(candidate) : null;
    const languageResolved = resolved !== null;
    const plaintext = resolved === null || resolved.plaintext;
    const fence = {
      index: this._fenceCount,
      info: parsedInfo.info,
      infoLanguage: parsedInfo.infoLanguage,
      meta: parsedInfo.meta,
      language: resolved ? resolved.id : null,
      languageResolved,
      plaintext,
      unresolvedLanguage: !resolved && candidate ? candidate : undefined,
      char: opener.char,
      length: opener.length,
      startOffset,
      contentStartOffset,
      code: '',
      tokens: null,
      lines: null,
      flatTokens: null,
      html: '',
      lastCode: null,
      emittedCode: null,
      complete: false,
      closed: false,
    };
    this._fenceCount += 1;
    this._current = fence;
    this._state = 'inside';
    this._pendingLine = '';
    this._ensureComputed(fence, '');
    fence.emittedCode = '';
    const snapshot = publicFence(fence, false, false);
    this.fences[fence.index] = snapshot;
    this._emit(Object.assign({ type: 'fence-open' }, snapshot), events);
  }

  _emitUpdate(fence, events) {
    if (this.token.cancelled) return;
    this._ensureComputed(fence, fence.code);
    fence.emittedCode = fence.code;
    const snapshot = publicFence(fence, false, false);
    this.fences[fence.index] = snapshot;
    this._emit(Object.assign({ type: 'fence-update' }, snapshot), events);
  }

  _emitClose(fence, closed, events) {
    if (this.token.cancelled) return;
    this._ensureComputed(fence, fence.code);
    fence.complete = true;
    fence.closed = closed;
    const snapshot = publicFence(fence, true, closed);
    this.fences[fence.index] = snapshot;
    this._emit(Object.assign({ type: 'fence-close' }, snapshot), events);
  }

  _finishFence(closed, events) {
    const fence = this._current;
    if (fence) {
      if (fence.code !== fence.emittedCode && !this.token.cancelled) {
        this._emitUpdate(fence, events);
      }
      if (!this.token.cancelled) this._emitClose(fence, closed, events);
    }
    this._current = null;
    this._pendingLine = '';
    if (!this.token.cancelled) this._state = 'outside';
  }

  _handleOutsideLine(rawLine, lineStart, lineEnd, events) {
    const opener = parseFenceOpenerLine(rawLine);
    if (opener) {
      this._openFence(opener, lineStart, lineEnd, events);
      return;
    }
    const text = rawLine + '\n';
    this.text += text;
    this._emit({ type: 'text', text }, events);
  }

  _process(chunk, events) {
    for (let index = 0; index < chunk.length; index += 1) {
      if (this.token.cancelled) return;
      const ch = chunk[index];
      this._position += 1;
      if (this._state === 'outside') {
        this._pendingOpener += ch;
        if (ch === '\n') {
          const rawLine = this._pendingOpener.slice(0, -1);
          this._pendingOpener = '';
          const lineEnd = this._position;
          const lineStart = lineEnd - (rawLine.length + 1);
          this._handleOutsideLine(rawLine, lineStart, lineEnd, events);
        }
      } else if (this._state === 'inside') {
        const fence = this._current;
        this._pendingLine += ch;
        if (ch === '\n') {
          const rawLine = this._pendingLine.slice(0, -1);
          this._pendingLine = '';
          if (isClosingFenceLine(rawLine, fence.char, fence.length)) {
            this._finishFence(true, events);
          } else {
            fence.code += rawLine + '\n';
          }
        } else if (!couldBeClosingPrefix(this._pendingLine, fence.char, fence.length)) {
          fence.code += this._pendingLine;
          this._pendingLine = '';
        }
      }
    }
  }

  push(chunk) {
    if (typeof chunk !== 'string') throw new TypeError('fence stream chunks must be strings');
    if (this.token.cancelled) return [];
    if (this._ended) throw new InputError('cannot push after end()');
    if (this._state !== 'outside' && this._state !== 'inside') {
      throw new InputError('fence stream is not accepting input');
    }
    const events = [];
    if (chunk.length > 0) this._process(chunk, events);
    if (
      !this.token.cancelled &&
      this._state === 'inside' &&
      this._current &&
      this._current.code !== this._current.emittedCode
    ) {
      this._emitUpdate(this._current, events);
    }
    return events;
  }

  end() {
    if (this.token.cancelled) return [];
    if (this._ended) return [];
    const events = [];
    if (this._state === 'outside') {
      if (this._pendingOpener.length > 0) {
        const rawLine = this._pendingOpener;
        this._pendingOpener = '';
        const lineEnd = this._position;
        const lineStart = lineEnd - rawLine.length;
        const opener = parseFenceOpenerLine(rawLine);
        if (opener) {
          this._openFence(opener, lineStart, lineEnd, events);
          if (!this.token.cancelled) this._finishFence(false, events);
        } else {
          this.text += rawLine;
          this._emit({ type: 'text', text: rawLine }, events);
        }
      }
    } else if (this._state === 'inside') {
      const fence = this._current;
      let closed = false;
      if (this._pendingLine.length > 0) {
        if (isClosingFenceLine(this._pendingLine, fence.char, fence.length)) {
          closed = true;
        } else {
          fence.code += this._pendingLine;
        }
        this._pendingLine = '';
      }
      if (!this.token.cancelled) this._finishFence(closed, events);
    }
    this._ended = true;
    if (this._state !== 'cancelled') this._state = 'ended';
    return events;
  }

  result() {
    return {
      text: this.text,
      fences: this.fences.map((fence) => Object.assign({}, fence)),
      cancelled: this.cancelled,
      ended: this._ended,
      cancelReason: this._cancelReason,
    };
  }

  dispose() {
    if (this._unsubscribe) this._unsubscribe();
    this._unsubscribe = () => {};
  }
}

function createFenceStream(options) {
  return new FenceStream(options || {});
}

function parseFences(markdown, options = {}) {
  if (typeof markdown !== 'string') throw new TypeError('parseFences expects a markdown string');
  const stream = new FenceStream(options);
  stream.push(markdown);
  stream.end();
  return stream.result();
}

async function consumeFenceStream(source, options = {}) {
  const stream = createFenceStream(options);
  const token = stream.token;
  let rejectCancel;
  const cancelPromise = new Promise((_resolve, reject) => {
    rejectCancel = reject;
  });
  cancelPromise.catch(() => {});
  const unsubscribe = token.onCancel((reason) => {
    const message = reason !== undefined ? `cancelled: ${reason}` : 'fence stream cancelled';
    rejectCancel(new CancelledError(message, { reason, details: { reason } }));
  });
  const checkCancelled = () => {
    token.throwIfCancelled();
    if (stream.cancelled) {
      throw new CancelledError('fence stream cancelled', {
        reason: stream.cancelReason,
        details: { reason: stream.cancelReason },
      });
    }
  };
  try {
    checkCancelled();
    if (typeof source === 'string') {
      stream.push(source);
      checkCancelled();
      stream.end();
      return stream.result();
    }
    if (!source || (typeof source[Symbol.asyncIterator] !== 'function' && typeof source[Symbol.iterator] !== 'function')) {
      throw new TypeError('consumeFenceStream expects an iterable or async iterable of chunks');
    }
    const iterator =
      typeof source[Symbol.asyncIterator] === 'function'
        ? source[Symbol.asyncIterator]()
        : source[Symbol.iterator]();
    for (;;) {
      checkCancelled();
      const next = await Promise.race([Promise.resolve(iterator.next()), cancelPromise]);
      checkCancelled();
      if (next.done) break;
      stream.push(next.value);
      checkCancelled();
    }
    stream.end();
    checkCancelled();
    return stream.result();
  } finally {
    unsubscribe();
  }
}

module.exports = {
  CancelledError,
  CancellationToken,
  createCancellationToken,
  FenceStream,
  StreamingFenceTokenizer: FenceStream,
  createFenceStream,
  createStreamingFenceTokenizer: createFenceStream,
  parseFences,
  consumeFenceStream,
  splitInfoString,
  parseFenceOpenerLine,
  isClosingFenceLine,
};
