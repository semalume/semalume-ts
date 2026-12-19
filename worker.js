'use strict';

// Web Worker entry + handler module for the Semalume runtime, and the
// main-thread WorkerClient with debounced live-editing helpers.
//
// The handler is exported so Node tests (and non-Worker hosts) can drive it
// directly:
//   const handler = createWorkerHandler();
//   const reply = await handler.handle({ id: 1, op: 'init', config });
//
// When loaded in a dedicated browser Worker global scope (window undefined,
// self.postMessage available) the handler is installed on `self.onmessage`
// automatically. The handler performs no network access of its own except
// through the explicit bundle configuration passed to `init`.

const { RUNTIME_VERSION } = require('./version.js');
const {
  BundleLoader,
  SemalumeError,
  MissingArtifactError,
  ChecksumError,
  CompatibilityError,
  ValidationError,
} = require('./bundle.js');
const { RegisterLoader } = require('./register.js');

const ERROR_CLASSES = {
  SemalumeError,
  MissingArtifactError,
  ChecksumError,
  CompatibilityError,
  ValidationError,
};

function defaultRuntimeFactory() {
  const { Runtime } = require('./index.js');
  return Runtime;
}

function normalizeEmbedded(embedded) {
  if (!embedded) return undefined;
  if (!Array.isArray(embedded)) throw new ValidationError('embedded must be an array');
  return embedded.map((item) => {
    if (!item || typeof item !== 'object') throw new ValidationError('embedded entries must be objects');
    const language = item.language !== undefined ? item.language : item.id !== undefined ? item.id : item.lang;
    const grammarJson = item.grammarJson !== undefined ? item.grammarJson : item.grammar;
    const classificationJson =
      item.classificationJson !== undefined
        ? item.classificationJson
        : item.semantics !== undefined
          ? item.semantics
          : item.classification;
    if (!language || typeof grammarJson !== 'string' || typeof classificationJson !== 'string') {
      throw new ValidationError('embedded entries require language, grammarJson, and classificationJson');
    }
    return { language, grammarJson, classificationJson };
  });
}

function serializeError(error) {
  if (error && typeof error === 'object') {
    const out = {
      name: error.name || 'Error',
      message: error.message || String(error),
    };
    if (error.code !== undefined) out.code = error.code;
    if (error.details !== undefined) out.details = error.details;
    return out;
  }
  return { name: 'Error', message: String(error) };
}

function errorFromReply(info) {
  const data = info || {};
  const name = data.name || 'SemalumeError';
  const options = {};
  if (data.code !== undefined) options.code = data.code;
  if (data.details !== undefined) options.details = data.details;
  if (name === 'Error' || name === 'TypeError' || name === 'RangeError') {
    const Builtin = name === 'TypeError' ? TypeError : name === 'RangeError' ? RangeError : Error;
    const error = new Builtin(data.message || 'worker error');
    if (data.code !== undefined) error.code = data.code;
    if (data.details !== undefined) error.details = data.details;
    return error;
  }
  const Ctor = ERROR_CLASSES[name] || SemalumeError;
  const error = new Ctor(data.message || 'worker error', options);
  error.name = name;
  return error;
}

function artifactInfoFromHandle(handle, loader) {
  return {
    id: handle.id,
    version: handle.version,
    checksum: handle.checksums.semantics,
    grammar_checksum: handle.checksums.grammar,
    source_hash: handle.checksums.source_hash,
    embedded: [...handle.embedded],
    bundle_version: loader ? loader.manifest.bundle_version : null,
    vocabulary_version: loader
      ? loader.manifest.vocabulary_version
      : handle.vocabulary && handle.vocabulary.version
        ? handle.vocabulary.version
        : null,
  };
}

function createWorkerHandler(options = {}) {
  const RuntimeFactory = options.RuntimeFactory || options.Runtime || defaultRuntimeFactory;
  let runtime = null;
  let language = null;
  let currentHandle = null;
  let loader = null;
  let register = null;
  let registerKey = null;
  let artifactInfo = null;
  let runtimeVersion = options.runtimeVersion || RUNTIME_VERSION;

  function info() {
    return {
      language,
      runtimeVersion,
      initialized: runtime !== null,
      bundle_version: loader ? loader.manifest.bundle_version : null,
      vocabulary_version: loader
        ? loader.manifest.vocabulary_version
        : artifactInfo
          ? artifactInfo.vocabulary_version || null
          : null,
      register_key: registerKey,
      artifact: artifactInfo,
    };
  }

  function requireRuntime() {
    if (!runtime) {
      throw new SemalumeError('worker runtime is not initialized; send an init request first', {
        code: 'not_initialized',
      });
    }
    return runtime;
  }

  async function initialize(config = {}) {
    if (!config || typeof config !== 'object') {
      throw new ValidationError('init requires a config object');
    }
    if (config.register || config.registerUrl || config.registerDocument) {
      const registerOptions = {
        runtimeVersion: config.runtimeVersion || options.runtimeVersion,
        fetch: config.fetch,
        offline: config.offline,
        storage: config.storage,
        baseUrl: config.baseUrl,
      };
      let nextRegister;
      if (
        config.register &&
        typeof config.register === 'object' &&
        typeof config.register.loadGrammar === 'function'
      ) {
        nextRegister = config.register;
      } else if (
        config.registerUrl ||
        (typeof config.register === 'string' && !config.register.trim().startsWith('{'))
      ) {
        nextRegister = await RegisterLoader.fromUrl(config.registerUrl || config.register, registerOptions);
      } else {
        const document =
          config.registerDocument !== undefined ? config.registerDocument : config.register;
        nextRegister = await RegisterLoader.fromPreloaded(document, registerOptions);
      }
      const key = config.grammarKey || config.language || config.id || null;
      if (!key) throw new ValidationError('register init requires grammarKey or language');
      const nextHandle = await nextRegister.loadGrammar(key);
      runtime = nextHandle.runtime;
      language = nextHandle.id;
      currentHandle = nextHandle;
      register = nextRegister;
      registerKey = key;
      loader = null;
      artifactInfo = artifactInfoFromHandle(nextHandle, null);
      runtimeVersion = nextRegister.runtimeVersion || RUNTIME_VERSION;
      return info();
    }
    if (config.bundle) {
      let nextLoader;
      if (config.bundle instanceof BundleLoader) {
        nextLoader = config.bundle;
      } else {
        nextLoader = await BundleLoader.fromPreloaded(config.bundle, {
          runtimeVersion: config.runtimeVersion || options.runtimeVersion,
          fetch: config.fetch,
          offline: config.offline,
          storage: config.storage,
          aliases: config.aliases,
        });
      }
      let requested = config.language || config.id || null;
      if (!requested) {
        const first = nextLoader.manifest.entries.find((entry) => entry.kind === 'language');
        requested = first ? first.id : null;
      }
      if (!requested) throw new MissingArtifactError('preloaded bundle has no language entries');
      const nextHandle = await nextLoader.loadLanguage(requested);
      runtime = nextHandle.runtime;
      language = nextHandle.id;
      currentHandle = nextHandle;
      loader = nextLoader;
      artifactInfo = artifactInfoFromHandle(nextHandle, nextLoader);
      runtimeVersion = nextLoader.runtimeVersion || RUNTIME_VERSION;
      return info();
    }
    const grammarJson = config.grammarJson !== undefined ? config.grammarJson : config.grammar;
    const classificationJson =
      config.classificationJson !== undefined
        ? config.classificationJson
        : config.semanticsJson !== undefined
          ? config.semanticsJson
          : config.semantics;
    if (typeof grammarJson !== 'string' || typeof classificationJson !== 'string') {
      throw new ValidationError(
        'init requires grammarJson and classificationJson (or a preloaded bundle config)'
      );
    }
    const embedded = normalizeEmbedded(config.embedded);
    let nextLanguage = config.language || config.id || null;
    if (!nextLanguage) {
      try {
        const parsed = JSON.parse(classificationJson);
        if (parsed && typeof parsed.language === 'string') nextLanguage = parsed.language;
      } catch (_error) {
        nextLanguage = null;
      }
    }
    const RuntimeCtor = RuntimeFactory();
    runtime = new RuntimeCtor(grammarJson, classificationJson, nextLanguage || undefined, embedded);
    language = nextLanguage;
    currentHandle = null;
    loader = null;
    artifactInfo = {
      id: nextLanguage,
      embedded: embedded ? embedded.map((item) => item.language) : [],
      bundle_version: null,
      vocabulary_version: config.vocabularyVersion || null,
    };
    return info();
  }

  async function setLanguage(nextToken) {
    if (register) {
      const nextHandle = await register.loadGrammar(nextToken);
      runtime = nextHandle.runtime;
      language = nextHandle.id;
      currentHandle = nextHandle;
      registerKey = nextToken;
      artifactInfo = artifactInfoFromHandle(nextHandle, null);
      return info();
    }
    if (!loader) {
      throw new SemalumeError(
        'setLanguage requires a worker initialized with a preloaded bundle or a register',
        { code: 'no_bundle' }
      );
    }
    const nextHandle = await loader.loadLanguage(nextToken);
    runtime = nextHandle.runtime;
    language = nextHandle.id;
    currentHandle = nextHandle;
    artifactInfo = artifactInfoFromHandle(nextHandle, loader);
    return info();
  }

  async function dispatch(message) {
    if (!message || typeof message !== 'object') {
      throw new ValidationError('worker request must be an object');
    }
    const op = message.op || message.type || message.method;
    if (op === 'ping') return { pong: true };
    if (op === 'init') return initialize(message.config || message);
    if (op === 'info') return info();
    if (op === 'setLanguage') return setLanguage(message.language || message.id);
    if (op === 'tokenize') {
      const rt = requireRuntime();
      const input = message.input !== undefined ? String(message.input) : '';
      const entry = message.entry;
      const encoding = message.encoding || 'utf-16';
      const format = message.format || message.kind || 'semantic-tokens';
      if (format === 'semantic-tokens' || format === 'semanticTokens') {
        return JSON.parse(rt.semanticTokensJson(input, encoding, entry));
      }
      if (format === 'editor-tokens' || format === 'editorTokens') {
        return JSON.parse(rt.editorTokensJson(input, encoding, entry));
      }
      if (format === 'tokens' || format === 'tokenize') {
        return JSON.parse(rt.tokenizeJson(input, entry));
      }
      if (format === 'stream' || format === 'semantic-stream') {
        return JSON.parse(rt.semanticStreamJson(input, entry));
      }
      if (format === 'html') {
        if (typeof message.themeJson !== 'string') {
          throw new ValidationError('tokenize format html requires themeJson');
        }
        return rt.renderHtml(input, message.themeJson, entry);
      }
      throw new ValidationError(`unknown tokenize format: ${format}`);
    }
    if (op === 'semanticTokens') {
      const rt = requireRuntime();
      const input = message.input !== undefined ? String(message.input) : '';
      return JSON.parse(rt.semanticTokensJson(input, message.encoding || 'utf-16', message.entry));
    }
    if (op === 'editorTokens') {
      const rt = requireRuntime();
      const input = message.input !== undefined ? String(message.input) : '';
      return JSON.parse(rt.editorTokensJson(input, message.encoding || 'utf-16', message.entry));
    }
    if (op === 'diagnostics') {
      const rt = requireRuntime();
      const input = message.input !== undefined ? String(message.input) : '';
      const payload = JSON.parse(rt.tokenizeJson(input, message.entry));
      return payload.diagnostics || [];
    }
    if (op === 'format') {
      const rt = requireRuntime();
      const input = message.input !== undefined ? String(message.input) : '';
      const raw = rt.formatJson(
        input,
        message.modelJson,
        message.mode || 'full',
        message.start,
        message.end,
        message.offset,
        message.typed,
        message.entry
      );
      return JSON.parse(raw);
    }
    throw new ValidationError(`unknown worker op: ${JSON.stringify(op)}`);
  }

  async function handle(message) {
    const id = message && typeof message === 'object' ? message.id : undefined;
    try {
      const result = await dispatch(message);
      return id === undefined ? { ok: true, result } : { id, ok: true, result };
    } catch (error) {
      const serialized = serializeError(error);
      return id === undefined ? { ok: false, error: serialized } : { id, ok: false, error: serialized };
    }
  }

  return {
    handle,
    handleMessage: handle,
    info,
    get language() {
      return language;
    },
    get initialized() {
      return runtime !== null;
    },
    get handleResult() {
      return currentHandle;
    },
  };
}

function handleRequest(handler, request) {
  return handler.handle(request);
}

function createHandlerTransport(handler) {
  const listeners = new Set();
  function emit(event) {
    for (const listener of Array.from(listeners)) {
      listener(event);
    }
  }
  return {
    postMessage(message) {
      Promise.resolve()
        .then(() => handler.handle(message))
        .then(
          (reply) => emit({ data: reply }),
          (error) => emit({ data: { id: message && message.id, ok: false, error: serializeError(error) } })
        );
    },
    addEventListener(type, listener) {
      if (type === 'message') listeners.add(listener);
    },
    removeEventListener(type, listener) {
      if (type === 'message') listeners.delete(listener);
    },
  };
}

function debounce(fn, waitMs = 100) {
  let timer = null;
  let lastArgs = null;
  const debounced = (...args) => {
    lastArgs = args;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      const callArgs = lastArgs;
      lastArgs = null;
      fn(...callArgs);
    }, waitMs);
  };
  debounced.cancel = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    lastArgs = null;
  };
  debounced.flush = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    const callArgs = lastArgs;
    lastArgs = null;
    if (callArgs) return fn(...callArgs);
    return undefined;
  };
  return debounced;
}

class WorkerClient {
  constructor(worker, options = {}) {
    this._pending = new Map();
    this._nextId = 1;
    this._disposed = false;
    this._listenMode = null;
    this._previousOnMessage = null;
    this._onMessage = (event) => {
      const data = event && typeof event === 'object' && 'data' in event ? event.data : event;
      if (!data || typeof data !== 'object') return;
      const pending = this._pending.get(data.id);
      if (!pending) return;
      this._pending.delete(data.id);
      if (data.ok) pending.resolve(data.result);
      else pending.reject(errorFromReply(data.error));
    };
    const target = options.handler ? createHandlerTransport(options.handler) : worker;
    if (!target || typeof target.postMessage !== 'function') {
      throw new TypeError('WorkerClient requires a Worker-like object or { handler }');
    }
    this._worker = target;
    if (typeof target.addEventListener === 'function') {
      target.addEventListener('message', this._onMessage);
      this._listenMode = 'listener';
    } else {
      this._previousOnMessage = target.onmessage || null;
      target.onmessage = this._onMessage;
      this._listenMode = 'onmessage';
    }
  }

  static fromHandler(handler, options = {}) {
    return new WorkerClient(null, { ...options, handler });
  }

  request(message) {
    if (this._disposed) {
      return Promise.reject(new SemalumeError('worker client is disposed', { code: 'disposed' }));
    }
    const id = message.id !== undefined ? message.id : this._nextId++;
    const payload = { ...message, id };
    return new Promise((resolve, reject) => {
      this._pending.set(id, { resolve, reject });
      try {
        this._worker.postMessage(payload);
      } catch (error) {
        this._pending.delete(id);
        reject(error);
      }
    });
  }

  init(config) {
    return this.request({ op: 'init', config });
  }

  tokenize(input, options = {}) {
    return this.request({ op: 'tokenize', input, ...options });
  }

  diagnostics(input, options = {}) {
    return this.request({ op: 'diagnostics', input, ...options });
  }

  semanticTokens(input, options = {}) {
    return this.request({ op: 'tokenize', input, format: 'semantic-tokens', ...options });
  }

  editorTokens(input, options = {}) {
    return this.request({ op: 'tokenize', input, format: 'editor-tokens', ...options });
  }

  format(input, options = {}) {
    return this.request({ op: 'format', input, ...options });
  }

  setLanguage(language) {
    return this.request({ op: 'setLanguage', language });
  }

  info() {
    return this.request({ op: 'info' });
  }

  ping() {
    return this.request({ op: 'ping' });
  }

  createLiveTokenizer(options = {}) {
    return createLiveTokenizer(this, options);
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    if (this._listenMode === 'listener' && typeof this._worker.removeEventListener === 'function') {
      this._worker.removeEventListener('message', this._onMessage);
    } else if (this._listenMode === 'onmessage' && this._worker.onmessage === this._onMessage) {
      this._worker.onmessage = this._previousOnMessage;
    }
    for (const pending of this._pending.values()) {
      pending.reject(new SemalumeError('worker client disposed', { code: 'disposed' }));
    }
    this._pending.clear();
  }
}

function createLiveTokenizer(client, options = {}) {
  const waitMs = options.waitMs !== undefined ? options.waitMs : 120;
  const onTokens = options.onTokens || function noop() {};
  const onError = options.onError || null;
  let timer = null;
  let pending = null;
  let sequence = 0;
  let disposed = false;

  async function run() {
    timer = null;
    const job = pending;
    pending = null;
    if (!job || disposed) return undefined;
    try {
      const result = await client.tokenize(job.input, job.options || {});
      if (!disposed && job.sequence === sequence) {
        onTokens(result, job);
        return result;
      }
      return result;
    } catch (error) {
      if (!disposed && job.sequence === sequence) {
        if (onError) {
          onError(error, job);
          return undefined;
        }
        throw error;
      }
      return undefined;
    }
  }

  return {
    update(input, requestOptions = {}) {
      if (disposed) return;
      sequence += 1;
      pending = { input, options: requestOptions, sequence };
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        run().catch(() => {});
      }, waitMs);
    },
    flush() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      return run();
    },
    cancel() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      pending = null;
      sequence += 1;
    },
    dispose() {
      if (disposed) return;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      pending = null;
      sequence += 1;
      disposed = true;
    },
    get pending() {
      return pending !== null;
    },
  };
}

function installWorkerScope(scope, handler = createWorkerHandler()) {
  scope.onmessage = (event) => {
    const request = event && typeof event === 'object' && 'data' in event ? event.data : event;
    return handler.handle(request).then((reply) => {
      scope.postMessage(reply);
      return reply;
    });
  };
  return handler;
}

const isDedicatedWorkerScope =
  typeof self !== 'undefined' &&
  typeof self.postMessage === 'function' &&
  typeof window === 'undefined' &&
  typeof document === 'undefined';

if (isDedicatedWorkerScope) {
  installWorkerScope(self);
}

module.exports = {
  createWorkerHandler,
  handleRequest,
  installWorkerScope,
  createHandlerTransport,
  WorkerClient,
  createLiveTokenizer,
  debounce,
  serializeError,
  errorFromReply,
};
