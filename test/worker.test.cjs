'use strict';

const assert = require('node:assert/strict');

const {
  Runtime,
  createWorkerHandler,
  handleRequest,
  installWorkerScope,
  createHandlerTransport,
  WorkerClient,
  createLiveTokenizer,
  debounce,
  SemalumeError,
} = require('../index.js');
const fixture = require('./fixture.cjs');
const { RUNTIME_VERSION } = require('../version.js');

const INPUT = '{"a": [1, true]}';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function baseConfig() {
  const base = fixture.loadBaseTexts();
  return {
    grammarJson: base.grammarText,
    classificationJson: base.semanticsText,
    language: 'json',
  };
}

async function testHandlerFlatConfig() {
  const base = fixture.loadBaseTexts();
  const direct = new Runtime(base.grammarText, base.semanticsText);
  const handler = createWorkerHandler();

  const beforeInit = await handler.handle({ id: 99, op: 'tokenize', input: INPUT });
  assert.equal(beforeInit.id, 99);
  assert.equal(beforeInit.ok, false);
  assert.equal(beforeInit.error.code, 'not_initialized');
  assert.match(beforeInit.error.message, /not initialized/i);

  const initReply = await handler.handle({ id: 1, op: 'init', config: baseConfig() });
  assert.equal(initReply.id, 1);
  assert.equal(initReply.ok, true);
  assert.equal(initReply.result.language, 'json');
  assert.equal(initReply.result.initialized, true);
  assert.equal(initReply.result.runtimeVersion, RUNTIME_VERSION);

  const tokenizeReply = await handler.handle({ id: 2, op: 'tokenize', input: INPUT });
  assert.equal(tokenizeReply.id, 2);
  assert.equal(tokenizeReply.ok, true);
  assert.deepEqual(tokenizeReply.result, JSON.parse(direct.semanticTokensJson(INPUT)));

  const editorReply = await handler.handle({ id: 3, op: 'tokenize', input: INPUT, format: 'editor-tokens' });
  assert.deepEqual(editorReply.result, JSON.parse(direct.editorTokensJson(INPUT)));

  const tokensReply = await handler.handle({ id: 4, op: 'tokenize', input: INPUT, format: 'tokens' });
  assert.deepEqual(tokensReply.result, JSON.parse(direct.tokenizeJson(INPUT)));

  const streamReply = await handler.handle({ id: 5, op: 'tokenize', input: INPUT, format: 'stream' });
  assert.deepEqual(streamReply.result, JSON.parse(direct.semanticStreamJson(INPUT)));

  const formatReply = await handler.handle({ id: 6, op: 'format', input: '{"a":1}' });
  assert.deepEqual(formatReply.result, JSON.parse(direct.formatJson('{"a":1}')));

  const semanticOpReply = await handleRequest(handler, { id: 7, op: 'semanticTokens', input: INPUT });
  assert.deepEqual(semanticOpReply.result, JSON.parse(direct.semanticTokensJson(INPUT)));

  const ping = await handler.handle({ id: 8, op: 'ping' });
  assert.deepEqual(ping.result, { pong: true });

  const badOp = await handler.handle({ id: 9, op: 'nope' });
  assert.equal(badOp.ok, false);
  assert.equal(badOp.error.name, 'ValidationError');
  assert.match(badOp.error.message, /unknown worker op/i);

  const badInit = createWorkerHandler();
  const missingConfig = await badInit.handle({ id: 10, op: 'init', config: {} });
  assert.equal(missingConfig.ok, false);
  assert.equal(missingConfig.error.name, 'ValidationError');
}

async function testHandlerBundleConfigAndSetLanguage() {
  const base = fixture.loadBaseTexts();
  const direct = new Runtime(base.grammarText, base.semanticsText);
  const built = await fixture.buildBundle({ languages: ['json', 'outer'] });
  const handler = createWorkerHandler();

  const initReply = await handler.handle({
    id: 1,
    op: 'init',
    config: { bundle: built, language: 'json' },
  });
  assert.equal(initReply.ok, true);
  assert.equal(initReply.result.language, 'json');
  assert.equal(initReply.result.bundle_version, '1.0.0');
  assert.equal(initReply.result.vocabulary_version, '1.0.0');
  assert.deepEqual(initReply.result.artifact.embedded, []);
  assert.equal(initReply.result.artifact.version, '1.0.0');
  assert.ok(initReply.result.artifact.checksum.startsWith('sha256:'));

  const tokenReply = await handler.handle({ id: 2, op: 'tokenize', input: INPUT });
  assert.deepEqual(tokenReply.result, JSON.parse(direct.semanticTokensJson(INPUT)));

  const switchReply = await handler.handle({ id: 3, op: 'setLanguage', language: 'outeralias' });
  assert.equal(switchReply.ok, true);
  assert.equal(switchReply.result.language, 'outer');
  assert.deepEqual(switchReply.result.artifact.embedded, ['json']);

  const outerReply = await handler.handle({ id: 4, op: 'tokenize', input: INPUT });
  assert.equal(outerReply.ok, true);
  assert.deepEqual(outerReply.result.data, JSON.parse(direct.semanticTokensJson(INPUT)).data);

  const noBundle = createWorkerHandler();
  await noBundle.handle({ id: 5, op: 'init', config: baseConfig() });
  const noBundleReply = await noBundle.handle({ id: 6, op: 'setLanguage', language: 'json' });
  assert.equal(noBundleReply.ok, false);
  assert.equal(noBundleReply.error.code, 'no_bundle');

  const missingBuilt = await fixture.buildBundle();
  delete missingBuilt.files['languages/json/json.parg.json'];
  const missingHandler = createWorkerHandler();
  const missingReply = await missingHandler.handle({
    id: 7,
    op: 'init',
    config: { bundle: missingBuilt, language: 'json' },
  });
  assert.equal(missingReply.ok, false);
  assert.equal(missingReply.error.name, 'MissingArtifactError');
  assert.match(missingReply.error.message, /missing artifact json@1\.0\.0/);
  assert.match(missingReply.error.message, /semalume data install json/);
}

async function testInstallWorkerScope() {
  const base = fixture.loadBaseTexts();
  const direct = new Runtime(base.grammarText, base.semanticsText);
  const replies = [];
  const scope = {
    onmessage: null,
    postMessage(message) {
      replies.push(message);
    },
  };
  const handler = createWorkerHandler();
  installWorkerScope(scope, handler);
  assert.equal(typeof scope.onmessage, 'function');
  await scope.onmessage({ data: { id: 1, op: 'init', config: baseConfig() } });
  await scope.onmessage({ data: { id: 2, op: 'tokenize', input: INPUT } });
  assert.equal(replies.length, 2);
  assert.equal(replies[0].id, 1);
  assert.equal(replies[0].ok, true);
  assert.equal(replies[1].id, 2);
  assert.deepEqual(replies[1].result, JSON.parse(direct.semanticTokensJson(INPUT)));
}

async function testWorkerClientFromHandler() {
  const base = fixture.loadBaseTexts();
  const direct = new Runtime(base.grammarText, base.semanticsText);
  const client = WorkerClient.fromHandler(createWorkerHandler());
  const initInfo = await client.init(baseConfig());
  assert.equal(initInfo.language, 'json');
  const tokens = await client.tokenize(INPUT);
  assert.deepEqual(tokens, JSON.parse(direct.semanticTokensJson(INPUT)));
  assert.deepEqual(await client.semanticTokens(INPUT), JSON.parse(direct.semanticTokensJson(INPUT)));
  assert.deepEqual(await client.editorTokens(INPUT), JSON.parse(direct.editorTokensJson(INPUT)));
  assert.deepEqual(await client.ping(), { pong: true });
  const info = await client.info();
  assert.equal(info.initialized, true);
  const formatted = await client.format('{"a":1}');
  assert.deepEqual(formatted, JSON.parse(direct.formatJson('{"a":1}')));
  client.dispose();

  const uninitialized = WorkerClient.fromHandler(createWorkerHandler());
  await assert.rejects(
    () => uninitialized.tokenize(INPUT),
    (error) =>
      error instanceof SemalumeError &&
      error.code === 'not_initialized' &&
      /not initialized/i.test(error.message)
  );
  uninitialized.dispose();

  // Worker initialized from a preloaded bundle, switched by alias.
  const built = await fixture.buildBundle({ languages: ['json', 'outer'] });
  const bundleClient = WorkerClient.fromHandler(createWorkerHandler());
  const bundleInit = await bundleClient.init({ language: 'json', bundle: built });
  assert.equal(bundleInit.language, 'json');
  const switched = await bundleClient.setLanguage('outeralias');
  assert.equal(switched.language, 'outer');
  const outerTokens = await bundleClient.tokenize(INPUT);
  assert.deepEqual(outerTokens.data, JSON.parse(direct.semanticTokensJson(INPUT)).data);
  bundleClient.dispose();
}

async function testWorkerClientOnMessageTransport() {
  const base = fixture.loadBaseTexts();
  const direct = new Runtime(base.grammarText, base.semanticsText);
  const handler = createWorkerHandler();
  const fakeWorker = {
    onmessage: null,
    postMessage(message) {
      Promise.resolve(handler.handle(message)).then((reply) => {
        if (typeof fakeWorker.onmessage === 'function') fakeWorker.onmessage({ data: reply });
      });
    },
  };
  const client = new WorkerClient(fakeWorker);
  await client.init(baseConfig());
  const reply = await client.tokenize(INPUT);
  assert.deepEqual(reply, JSON.parse(direct.semanticTokensJson(INPUT)));
  const transport = createHandlerTransport(handler);
  assert.equal(typeof transport.postMessage, 'function');
  client.dispose();
  assert.equal(fakeWorker.onmessage, null);
}

async function testDebounceAndLiveTokenizer() {
  const calls = [];
  const debounced = debounce((value) => calls.push(value), 20);
  debounced('a');
  debounced('b');
  debounced('c');
  await sleep(50);
  assert.deepEqual(calls, ['c']);
  debounced('d');
  debounced.cancel();
  await sleep(40);
  assert.deepEqual(calls, ['c']);
  debounced('e');
  const flushed = debounced.flush();
  assert.equal(flushed, 2);
  assert.deepEqual(calls, ['c', 'e']);

  const base = fixture.loadBaseTexts();
  const direct = new Runtime(base.grammarText, base.semanticsText);
  const client = WorkerClient.fromHandler(createWorkerHandler());
  await client.init(baseConfig());
  const delivered = [];
  const live = client.createLiveTokenizer({
    waitMs: 20,
    onTokens(result, job) {
      delivered.push({ result, input: job.input });
    },
  });
  live.update('{"a": 1}');
  live.update('{"b": 2}');
  live.update('{"c": 3}');
  await sleep(70);
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].input, '{"c": 3}');
  assert.deepEqual(delivered[0].result, JSON.parse(direct.semanticTokensJson('{"c": 3}')));

  live.update('{"d": 4}');
  const flushResult = await live.flush();
  assert.deepEqual(flushResult, JSON.parse(direct.semanticTokensJson('{"d": 4}')));
  assert.equal(delivered.length, 2);
  assert.equal(delivered[1].input, '{"d": 4}');

  live.update('{"e": 5}');
  live.cancel();
  await sleep(50);
  assert.equal(delivered.length, 2);
  live.dispose();
  client.dispose();

  const errors = [];
  const badClient = WorkerClient.fromHandler(createWorkerHandler());
  const badLive = createLiveTokenizer(badClient, {
    waitMs: 5,
    onTokens() {
      throw new Error('should not deliver tokens');
    },
    onError(error) {
      errors.push(error);
    },
  });
  badLive.update('{"x": 1}');
  await sleep(40);
  assert.equal(errors.length, 1);
  assert.ok(errors[0] instanceof SemalumeError);
  badLive.dispose();
  badClient.dispose();
}

async function main() {
  await testHandlerFlatConfig();
  await testHandlerBundleConfigAndSetLanguage();
  await testInstallWorkerScope();
  await testWorkerClientFromHandler();
  await testWorkerClientOnMessageTransport();
  await testDebounceAndLiveTokenizer();
  console.log('ts worker ok');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
