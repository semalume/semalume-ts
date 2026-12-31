'use strict';

// Streaming / incremental fence tokenization tests: full-document parity,
// chunk-size invariance, partial info strings, incremental updates, closing
// fence edge cases, cancellation (token and AbortSignal), and token identity
// against the runtime token stream.

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const {
  Runtime,
  SemalumeError,
  SemalumeHighlighter,
  createFenceStream,
  parseFences,
  consumeFenceStream,
  CancellationToken,
  createCancellationToken,
  CancelledError,
} = require('../index.js');
const fixture = require('./fixture.cjs');

const root = path.resolve(__dirname, '../..');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');
const THEME = read('build/artifacts/themes/base16.dark.smlt.json');
const VOCABULARY = read('grammars/vocabulary/semalume-vocabulary.json');

function loadBase() {
  return fixture.loadBaseTexts();
}

function makeRuntime() {
  const base = loadBase();
  return new Runtime(base.grammarText, base.semanticsText);
}

function makeHighlighter(extra = {}) {
  return new SemalumeHighlighter({
    runtime: makeRuntime(),
    theme: THEME,
    vocabulary: VOCABULARY,
    ...extra,
  });
}

function runtimeTokenRecords(runtime, code) {
  const stream = runtime.tokenize(code);
  const bytes = Buffer.from(code, 'utf8');
  const records = [];
  // The adapter's token lines split at line endings (newlines delimit lines and
  // are not token content), so normalize the runtime's token stream the same
  // way before comparing content/role/modifier sequences.
  for (const token of stream.tokens) {
    const raw = bytes.subarray(token.offset, token.offset + token.length).toString('utf8');
    for (const part of raw.split(/\r?\n/)) {
      if (part.length === 0) continue;
      records.push({
        content: part,
        role: token.role,
        modifiers: (token.modifiers || []).slice(),
      });
    }
  }
  return records;
}

function themedTokenRecords(tokens) {
  return tokens.map((token) => ({
    content: token.content,
    role: token.role,
    modifiers: token.modifiers.slice(),
  }));
}

function assertFenceMatchesFull(highlighter, fence) {
  const lang = fence.plaintext ? 'text' : fence.language;
  const fullTokens = highlighter.codeToTokensSync(fence.code, { lang });
  assert.deepEqual(fence.lines, fullTokens.tokens, `lines for fence ${fence.index}`);
  assert.deepEqual(fence.tokens, fullTokens.flatTokens, `flat tokens for fence ${fence.index}`);
  assert.equal(fence.html, highlighter.codeToHtmlSync(fence.code, { lang }), `html for fence ${fence.index}`);
}

const FULL_DOCUMENT = [
  'Intro text',
  '',
  '```json title="a b"',
  '{"a": [1, true]}',
  '```',
  '',
  '~~~json',
  '{"b": "é😀"}',
  '~~~',
  '',
  '````',
  '```json',
  'not a fence',
  '```',
  '````',
  '',
  '   ```json',
  '{"c": 1}',
  '   ```',
  '',
  '```nope',
  'plain unknown',
  '```',
  '',
  '```text',
  '<b>',
  '```',
  '',
  '```json',
  '{"unterminated": true}',
].join('\n');

function testParseFencesFull() {
  const highlighter = makeHighlighter();
  const parsed = parseFences(FULL_DOCUMENT, { highlighter });
  assert.equal(parsed.cancelled, false);
  assert.equal(parsed.ended, true);
  assert.equal(parsed.fences.length, 7);

  const expected = [
    {
      infoLanguage: 'json',
      meta: 'title="a b"',
      language: 'json',
      plaintext: false,
      code: '{"a": [1, true]}\n',
      closed: true,
      delimiter: { char: '`', length: 3 },
    },
    {
      infoLanguage: 'json',
      meta: '',
      language: 'json',
      plaintext: false,
      code: '{"b": "é😀"}\n',
      closed: true,
      delimiter: { char: '~', length: 3 },
    },
    {
      infoLanguage: '',
      meta: '',
      language: null,
      plaintext: true,
      code: '```json\nnot a fence\n```\n',
      closed: true,
      delimiter: { char: '`', length: 4 },
    },
    {
      infoLanguage: 'json',
      meta: '',
      language: 'json',
      plaintext: false,
      code: '{"c": 1}\n',
      closed: true,
      delimiter: { char: '`', length: 3 },
    },
    {
      infoLanguage: 'nope',
      meta: '',
      language: null,
      languageResolved: false,
      unresolvedLanguage: 'nope',
      plaintext: true,
      code: 'plain unknown\n',
      closed: true,
    },
    {
      infoLanguage: 'text',
      meta: '',
      language: 'text',
      plaintext: true,
      code: '<b>\n',
      closed: true,
    },
    {
      infoLanguage: 'json',
      meta: '',
      language: 'json',
      plaintext: false,
      code: '{"unterminated": true}',
      closed: false,
      unterminated: true,
    },
  ];
  expected.forEach((item, index) => {
    const fence = parsed.fences[index];
    assert.equal(fence.index, index);
    for (const [key, value] of Object.entries(item)) {
      assert.deepEqual(fence[key], value, `fence ${index} ${key}`);
    }
    assert.equal(fence.complete, true);
    assertFenceMatchesFull(highlighter, fence);
  });

  // Non-fence text is preserved (including the unterminated-tail handling).
  assert.ok(parsed.text.startsWith('Intro text\n\n'));
  assert.ok(!parsed.text.includes('{"a"'));
  assert.ok(parsed.text.endsWith('\n'));

  // A backtick fence whose info string contains a backtick is not a fence.
  const notFence = parseFences('```a`b\nplain\n', { highlighter });
  assert.equal(notFence.fences.length, 0);
  assert.equal(notFence.text, '```a`b\nplain\n');

  // Four spaces of indentation and inline backticks are not fences.
  const indented = parseFences('    ```json\n{"a": 1}\n    ```\n', { highlighter });
  assert.equal(indented.fences.length, 0);
  assert.equal(indented.text, '    ```json\n{"a": 1}\n    ```\n');
  const inline = parseFences('text ```json\nrest\n', { highlighter });
  assert.equal(inline.fences.length, 0);
  assert.equal(inline.text, 'text ```json\nrest\n');

  // Empty fences still complete with empty tokens.
  const empty = parseFences('```json\n```', { highlighter });
  assert.equal(empty.fences.length, 1);
  assert.equal(empty.fences[0].code, '');
  assert.deepEqual(empty.fences[0].tokens, []);
  assert.equal(empty.fences[0].closed, true);

  // An opener line at EOF creates an empty unterminated fence.
  const openerAtEof = parseFences('text\n```json', { highlighter });
  assert.equal(openerAtEof.fences.length, 1);
  assert.equal(openerAtEof.fences[0].infoLanguage, 'json');
  assert.equal(openerAtEof.fences[0].closed, false);
  assert.equal(openerAtEof.fences[0].code, '');
}

function testChunkInvariance() {
  const highlighter = makeHighlighter();
  const baseline = parseFences(FULL_DOCUMENT, { highlighter });
  for (const chunkSize of [1, 2, 3, 5, 7, 13]) {
    const stream = createFenceStream({ highlighter });
    for (let index = 0; index < FULL_DOCUMENT.length; index += chunkSize) {
      stream.push(FULL_DOCUMENT.slice(index, index + chunkSize));
    }
    stream.end();
    const result = stream.result();
    assert.deepEqual(result.fences, baseline.fences, `fences for chunk size ${chunkSize}`);
    assert.equal(result.text, baseline.text, `text for chunk size ${chunkSize}`);
    assert.equal(result.cancelled, false);
    assert.equal(result.ended, true);
  }

  // Arbitrary split points, including inside fence openers, info strings,
  // closing lines, and CRLF sequences.
  const splitPoints = [1, 5, 12, 13, 14, 15, 21, 22, 23, 40, 55, 57, 80, 100, 120, 150];
  const stream = createFenceStream({ highlighter });
  let cursor = 0;
  for (const split of splitPoints) {
    if (split <= cursor || split >= FULL_DOCUMENT.length) continue;
    stream.push(FULL_DOCUMENT.slice(cursor, split));
    cursor = split;
  }
  stream.push(FULL_DOCUMENT.slice(cursor));
  stream.end();
  assert.deepEqual(stream.result().fences, baseline.fences);
}

function testPartialInfoStrings() {
  const highlighter = makeHighlighter({
    aliases: { javascript: 'json', java: 'json' },
  });
  const stream = createFenceStream({ highlighter });
  let events = stream.push('```j');
  assert.equal(events.length, 0);
  assert.equal(stream.pendingInfo, '```j');
  assert.equal(stream.fences.length, 0, 'no fence opens before the info line ends');

  events = stream.push('avascr');
  assert.equal(events.length, 0);
  assert.equal(stream.pendingInfo, '```javascr');
  assert.equal(stream.fences.length, 0, 'ambiguous partial info string waits for its terminator');

  events = stream.push('ipt\n');
  assert.deepEqual(events.map((event) => event.type), ['fence-open']);
  assert.equal(events[0].infoLanguage, 'javascript');
  assert.equal(events[0].language, 'json');
  assert.equal(events[0].languageResolved, true);
  assert.equal(stream.pendingInfo, '');

  events = stream.push('{"a": 1}\n```\n');
  assert.deepEqual(events.map((event) => event.type), ['fence-update', 'fence-close']);
  const result = stream.result();
  assert.equal(result.fences.length, 1);
  assert.equal(result.fences[0].code, '{"a": 1}\n');
  assertFenceMatchesFull(highlighter, result.fences[0]);
  const full = highlighter.codeToTokensSync('{"a": 1}\n', { lang: 'json' });
  assert.deepEqual(result.fences[0].lines, full.tokens);
}

function testIncrementalUpdates() {
  const highlighter = makeHighlighter();
  const runtime = highlighter.resolveLanguage('json').runtime;
  const stream = createFenceStream({ highlighter });
  const events = [];
  const collect = (chunk) => {
    for (const event of stream.push(chunk)) events.push(event);
  };
  collect('```json\n');
  collect('{"a":');
  collect(' [1, true]}\n');
  collect('```\n');
  for (const event of stream.end()) events.push(event);

  const types = events.map((event) => event.type);
  assert.deepEqual(types, ['fence-open', 'fence-update', 'fence-update', 'fence-close']);
  const updates = events.filter((event) => event.type === 'fence-update');
  assert.deepEqual(updates.map((event) => event.code), ['{"a":', '{"a": [1, true]}\n']);
  for (const event of updates) {
    const full = highlighter.codeToTokensSync(event.code, { lang: 'json' });
    assert.deepEqual(event.lines, full.tokens, `update tokens for ${JSON.stringify(event.code)}`);
    assert.deepEqual(event.tokens, full.flatTokens);
    assert.equal(event.html, highlighter.codeToHtmlSync(event.code, { lang: 'json' }));
    assert.equal(event.complete, false);
  }

  const close = events[events.length - 1];
  assert.equal(close.complete, true);
  assert.equal(close.closed, true);
  assert.equal(close.unterminated, false);
  assert.equal(close.code, '{"a": [1, true]}\n');
  assert.equal(close.html, highlighter.codeToHtmlSync(close.code, { lang: 'json' }));
  assert.deepEqual(close.lines, highlighter.codeToTokensSync(close.code, { lang: 'json' }).tokens);

  // Token-identical to the runtime's own token stream (roles, modifiers, text).
  assert.deepEqual(
    themedTokenRecords(close.tokens),
    runtimeTokenRecords(runtime, close.code)
  );
  assert.equal(stream.result().fences[0].tokens.length, close.tokens.length);
}

function testClosingFenceEdgeCases() {
  const highlighter = makeHighlighter();

  // Partial closing fence prefixes are held, not tokenized as code.
  const stream = createFenceStream({ highlighter });
  const events = [];
  const push = (chunk) => {
    for (const event of stream.push(chunk)) events.push(event);
  };
  push('```json\n');
  push('{"a":');
  push('1}');
  push('`');
  assert.equal(stream.pendingInfo, '`');
  push('``');
  assert.equal(stream.pendingInfo, '```');
  assert.equal(stream.result().fences[0].closed, false);
  push('\n');
  const close = events[events.length - 1];
  assert.equal(close.type, 'fence-close');
  assert.equal(close.closed, true);
  assert.equal(close.code, '{"a":1}');
  const full = highlighter.codeToTokensSync('{"a":1}', { lang: 'json' });
  assert.deepEqual(close.lines, full.tokens);

  // A closer-looking line with trailing non-space content is code.
  const contentStream = createFenceStream({ highlighter });
  contentStream.push('```json\n```x\n{"a": 1}\n```\n');
  contentStream.end();
  const content = contentStream.result().fences[0];
  assert.equal(content.closed, true);
  assert.equal(content.code, '```x\n{"a": 1}\n');
  assertFenceMatchesFull(highlighter, content);

  // A shorter closing fence does not close; a longer one does.
  const shortStream = createFenceStream({ highlighter });
  shortStream.push('```json\n{"a": 1}\n``\n````\n');
  shortStream.end();
  const shortFence = shortStream.result().fences[0];
  assert.equal(shortFence.closed, true);
  assert.equal(shortFence.code, '{"a": 1}\n``\n');

  // Same fence character required: tildes do not close backticks.
  const mixedStream = createFenceStream({ highlighter });
  mixedStream.push('```json\n~~~\n```\n');
  mixedStream.end();
  const mixedFence = mixedStream.result().fences[0];
  assert.equal(mixedFence.closed, true);
  assert.equal(mixedFence.code, '~~~\n');

  // Trailing spaces after the closing fence are allowed.
  const spaced = createFenceStream({ highlighter });
  spaced.push('```json\n{"a": 1}\n```   \n');
  spaced.end();
  assert.equal(spaced.result().fences[0].closed, true);
  assert.equal(spaced.result().fences[0].code, '{"a": 1}\n');

  // CRLF closing fence and CRLF code preserve the code bytes exactly.
  const crlf = createFenceStream({ highlighter });
  crlf.push('```json\r\n');
  crlf.push('{"a": 1}\r\n');
  crlf.push('```\r\n');
  crlf.end();
  const crlfFence = crlf.result().fences[0];
  assert.equal(crlfFence.closed, true);
  assert.equal(crlfFence.code, '{"a": 1}\r\n');
  assertFenceMatchesFull(highlighter, crlfFence);
  assert.ok(!crlfFence.html.includes('\r'));

  // Trailing newline before the closer is part of the code.
  const trailing = parseFences('```json\n{"a": 1}\n\n```\n', { highlighter });
  assert.equal(trailing.fences[0].code, '{"a": 1}\n\n');
}

function testUnresolvedAndDefaultLanguage() {
  const highlighter = makeHighlighter();
  const stream = createFenceStream({ highlighter });
  const events = [];
  for (const event of stream.push('```nope\nalpha <b>\n```\n')) events.push(event);
  for (const event of stream.end()) events.push(event);
  const close = events.find((event) => event.type === 'fence-close');
  assert.equal(close.languageResolved, false);
  assert.equal(close.language, null);
  assert.equal(close.unresolvedLanguage, 'nope');
  assert.equal(close.plaintext, true);
  assert.ok(close.tokens.every((token) => token.role === 'text'));
  assert.equal(close.html, highlighter.codeToHtmlSync('alpha <b>\n', { lang: 'text' }));

  // defaultLanguage highlights fences without an info string.
  const defaultStream = createFenceStream({ highlighter, defaultLanguage: 'json' });
  defaultStream.push('```\n{"a": 1}\n```\n');
  defaultStream.end();
  const fence = defaultStream.result().fences[0];
  assert.equal(fence.infoLanguage, '');
  assert.equal(fence.language, 'json');
  assert.equal(fence.languageResolved, true);
  assertFenceMatchesFull(highlighter, fence);
  assert.ok(fence.tokens.some((token) => token.role === 'number.integer'));
}

function testCancellation() {
  const highlighter = makeHighlighter();

  // Token cancellation triggered from an event callback stops all further work.
  const token = createCancellationToken();
  assert.ok(token instanceof CancellationToken);
  const seen = [];
  let stream;
  stream = createFenceStream({
    highlighter,
    token,
    onEvent(event) {
      seen.push(event.type);
      if (event.type === 'fence-update' && !token.cancelled) {
        stream.cancel('stop after first update');
      }
    },
  });
  const first = stream.push('```json\n{"a": 1}\n');
  assert.deepEqual(first.map((event) => event.type), ['fence-open', 'fence-update']);
  assert.equal(token.cancelled, true);
  assert.equal(stream.cancelled, true);
  assert.equal(stream.cancelReason, 'stop after first update');
  assert.deepEqual(stream.push('{"b": 2}\n```\n'), []);
  assert.deepEqual(stream.end(), []);
  assert.deepEqual(seen, ['fence-open', 'fence-update']);
  assert.equal(stream.cancel('again'), false);
  assert.throws(
    () => token.throwIfCancelled(),
    (error) => error instanceof CancelledError && error instanceof SemalumeError && error.code === 'cancelled'
  );
  const result = stream.result();
  assert.equal(result.cancelled, true);
  assert.equal(result.fences.length, 1);
  assert.equal(result.fences[0].code, '{"a": 1}\n');
  assert.equal(result.fences[0].complete, false);
  // Snapshot at cancellation is token-identical to full tokenization.
  const full = highlighter.codeToTokensSync(result.fences[0].code, { lang: 'json' });
  assert.deepEqual(result.fences[0].lines, full.tokens);
  assert.deepEqual(result.fences[0].tokens, full.flatTokens);

  // AbortSignal cancellation.
  const controller = new AbortController();
  const abortEvents = [];
  const abortStream = createFenceStream({
    highlighter,
    signal: controller.signal,
    onEvent(event) {
      abortEvents.push(event.type);
    },
  });
  abortStream.push('```json\n{"a": 1}\n');
  controller.abort('abort reason');
  assert.equal(abortStream.cancelled, true);
  assert.equal(abortStream.cancelReason, 'abort reason');
  assert.deepEqual(abortStream.push('{"b": 2}\n```\n'), []);
  assert.deepEqual(abortStream.end(), []);
  assert.ok(!abortEvents.includes('fence-close'));

  // Already-aborted signal and pre-cancelled tokens produce no events.
  const preAborted = new AbortController();
  preAborted.abort('already');
  const preStream = createFenceStream({ highlighter, signal: preAborted.signal });
  assert.equal(preStream.cancelled, true);
  assert.deepEqual(preStream.push('```json\n{"a": 1}\n```\n'), []);
  assert.deepEqual(preStream.result().fences, []);

  const preToken = createCancellationToken();
  preToken.cancel('before start');
  const preTokenStream = createFenceStream({ highlighter, token: preToken });
  assert.equal(preTokenStream.cancelled, true);
  assert.deepEqual(preTokenStream.push('```json\nx\n```\n'), []);
  assert.deepEqual(preTokenStream.end(), []);
}

async function testConsumeFenceStream() {
  const highlighter = makeHighlighter();
  const chunks = ['```json\n', '{"a": 1}\n', '```\n', 'tail'];
  async function* source() {
    for (const chunk of chunks) yield chunk;
  }
  const consumed = await consumeFenceStream(source(), { highlighter });
  const parsed = parseFences(chunks.join(''), { highlighter });
  assert.deepEqual(consumed.fences, parsed.fences);
  assert.equal(consumed.text, parsed.text);
  assert.equal(consumed.cancelled, false);
  assert.equal(consumed.ended, true);

  // String source shorthand.
  const fromString = await consumeFenceStream(FULL_DOCUMENT, { highlighter });
  assert.deepEqual(fromString.fences, parseFences(FULL_DOCUMENT, { highlighter }).fences);

  // Cancellation from an event callback through a shared token rejects with
  // CancelledError and stops further events.
  const seen = [];
  const token = createCancellationToken();
  await assert.rejects(
    consumeFenceStream(
      (async function* () {
        yield '```json\n';
        yield '{"a": 1}\n';
        yield '{"b": 2}\n```\n';
      })(),
      {
        highlighter,
        token,
        onEvent(event) {
          seen.push(event.type);
          if (event.type === 'fence-update') token.cancel('external stop');
        },
      }
    ),
    (error) => error instanceof CancelledError && error.code === 'cancelled' && /external stop/.test(error.message)
  );
  assert.deepEqual(seen, ['fence-open', 'fence-update']);

  // AbortSignal while waiting for the next chunk rejects promptly.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort('timeout'), 20);
  const pendingSource = (async function* () {
    yield '```json\n';
    yield '{"a": 1}\n';
    await new Promise(() => {});
  })();
  const started = Date.now();
  await assert.rejects(
    consumeFenceStream(pendingSource, { highlighter, signal: controller.signal }),
    (error) => error instanceof CancelledError && /timeout/.test(error.message)
  );
  clearTimeout(timer);
  assert.ok(Date.now() - started < 2000, 'cancellation interrupts awaiting chunks');

  // Already-cancelled token rejects before consuming anything.
  const preCancelled = createCancellationToken();
  preCancelled.cancel('already');
  await assert.rejects(
    consumeFenceStream(['```json\n'], { highlighter, token: preCancelled }),
    (error) => error instanceof CancelledError
  );
}

function testTokenParityWithRustStream() {
  const highlighter = makeHighlighter();
  const runtime = highlighter.resolveLanguage('json').runtime;
  const codes = [
    '{"a": [1, true], "b": "é😀"}\n',
    '{\r\n"é": "😀",\r\n"bad": [1,\r\n}\r\n',
    '{"nested": {"a": [{"b": 1}, {"c": 2}]}}',
  ];
  for (const code of codes) {
    const markdown = '```json\n' + code + '```';
    const stream = createFenceStream({ highlighter });
    for (let index = 0; index < markdown.length; index += 4) {
      stream.push(markdown.slice(index, index + 4));
    }
    stream.end();
    const fence = stream.result().fences[0];
    assert.equal(fence.code, code);
    assert.deepEqual(themedTokenRecords(fence.tokens), runtimeTokenRecords(runtime, code));
    assertFenceMatchesFull(highlighter, fence);
  }
}

async function main() {
  testParseFencesFull();
  testChunkInvariance();
  testPartialInfoStrings();
  testIncrementalUpdates();
  testClosingFenceEdgeCases();
  testUnresolvedAndDefaultLanguage();
  testCancellation();
  await testConsumeFenceStream();
  testTokenParityWithRustStream();
  console.log('ts streaming ok');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
