'use strict';

// End-to-end editor integration harness: a register-backed versioned bundle
// feeds the worker (semantic tokens, diagnostics, formatting, HTML theme
// rendering) through the WorkerClient, as the Metanorma online editor does.

const assert = require('node:assert/strict');

const {
  RegisterLoader,
  WorkerClient,
  createWorkerHandler,
  Runtime,
  MemoryStorage,
  createLanguagePicker,
} = require('../index.js');
const fixture = require('./fixture.cjs');

const INPUT = '{"a": [1, true]}';
const MALFORMED = '{"a": ';

async function setupEditorServer() {
  const built = await fixture.buildBundle({
    languages: ['json', 'outer'],
    themes: ['base16.dark'],
    formatting: ['json'],
  });
  const registerUrl = 'https://editor.test/semalume.register.json';
  const bundleBase = 'https://editor.test/bundle/';
  const registerDocument = {
    kind: 'semalume.register',
    schema_version: '1.0.0',
    id: 'metanorma-editor',
    default_source: 'official',
    sources: { official: { kind: 'bundle', manifest: './bundle/semalume.bundle.json' } },
    grammars: { js: { id: 'json' }, outer: { id: 'outer' } },
    themes: { dark: { id: 'base16.dark' } },
    formatting: { json: { id: 'json' } },
  };
  const urlMap = {};
  urlMap[registerUrl] = JSON.stringify(registerDocument);
  urlMap[bundleBase + 'semalume.bundle.json'] = JSON.stringify(built.manifest);
  for (const [relativePath, text] of Object.entries(built.files)) {
    urlMap[bundleBase + relativePath] = text;
  }
  const memory = fixture.createMemoryFetch(urlMap);
  return { built, registerUrl, bundleBase, registerDocument, memory };
}

async function testRegisterBackedWorkerEditorFlow() {
  const { built, registerUrl, bundleBase, memory } = await setupEditorServer();
  const register = await RegisterLoader.fromUrl(registerUrl, { fetch: memory.fetch });
  assert.deepEqual(memory.calls, [registerUrl], 'register load is lazy');

  const handler = createWorkerHandler();
  const client = WorkerClient.fromHandler(handler);
  const initInfo = await client.init({ register, language: 'js' });
  assert.equal(initInfo.language, 'json');
  assert.equal(initInfo.initialized, true);
  assert.equal(initInfo.register_key, 'js');
  assert.equal(initInfo.vocabulary_version, '1.0.0');
  assert.equal(initInfo.artifact.id, 'json');
  assert.equal(initInfo.artifact.version, '1.0.0');

  const afterInit = memory.calls.slice(1);
  assert.ok(afterInit.includes(bundleBase + 'semalume.bundle.json'));
  assert.ok(afterInit.some((url) => url.endsWith('/vocabulary.json')));
  assert.ok(!afterInit.some((url) => url.includes('/outer/')));
  assert.ok(!afterInit.some((url) => url.includes('/themes/')));
  assert.ok(!afterInit.some((url) => url.includes('/formatting/')));

  const base = fixture.loadBaseTexts();
  const direct = new Runtime(base.grammarText, base.semanticsText, 'json');

  // Semantic tokens (the editor's semantic-tokens provider payload).
  const semantic = await client.semanticTokens(INPUT);
  const directSemantic = JSON.parse(direct.semanticTokensJson(INPUT));
  assert.equal(semantic.kind, 'semalume.semantic-tokens');
  assert.deepEqual(semantic.data, directSemantic.data);

  // Diagnostics for malformed input.
  const diagnostics = await client.diagnostics(MALFORMED);
  assert.ok(Array.isArray(diagnostics));
  assert.ok(diagnostics.some((entry) => entry.code === 'parse-recovery' && entry.line === 1));
  assert.deepEqual(await client.diagnostics(INPUT), []);

  // Formatting through the register-loaded formatting model.
  const formatting = await register.loadFormatting('json');
  const compact = '{"a":1,"b":[2,3]}';
  const formatted = await client.format(compact, { modelJson: formatting.text });
  const directFormat = JSON.parse(direct.formatJson(compact, formatting.text));
  assert.equal(formatted.formatted, directFormat.formatted);
  assert.ok(formatted.edits.length > 0);

  // Theme rendering through the worker (register-loaded theme).
  const theme = await register.loadTheme('dark');
  const html = await client.tokenize(INPUT, { format: 'html', themeJson: theme.text });
  assert.equal(html, direct.renderHtml(INPUT, theme.text));
  assert.ok(html.includes('class="sl-'));
  assert.ok(!memory.calls.some((url) => url.includes('/validation/')));

  // Language switching via a register key.
  const beforeSwitch = memory.calls.length;
  const switched = await client.setLanguage('outer');
  assert.equal(switched.language, 'outer');
  assert.equal(switched.register_key, 'outer');
  const outerTokens = await client.semanticTokens(INPUT);
  assert.ok(outerTokens.data.length > 0);
  const switchCalls = memory.calls.slice(beforeSwitch);
  assert.ok(switchCalls.some((url) => url.includes('/outer/')));
  assert.ok(!switchCalls.some((url) => url.includes('/languages/json/')));

  // Language picker metadata comes from the bundle entries + package metadata,
  // and the register describes the app-level keys.
  const described = register.describe();
  const jsonHandle = await register.loadGrammar('js');
  const picker = createLanguagePicker(
    { entries: built.manifest.entries },
    {
      metadata: {
        json: { title: jsonHandle.package.title || 'JSON', aliases: jsonHandle.package.aliases || [] },
      },
    }
  );
  assert.ok(picker.options.some((option) => option.value === 'json'));
  assert.ok(picker.options.some((option) => option.value === 'outer'));
  assert.deepEqual(Object.keys(described.grammars).sort(), ['js', 'outer']);
  assert.equal(described.grammars.js.id, 'json');

  const pong = await client.request({ op: 'ping' });
  assert.deepEqual(pong, { pong: true });
}

async function testWorkerRegisterConfigVariants() {
  const { registerDocument, memory, bundleBase } = await setupEditorServer();

  // Register document passed to init (worker builds the RegisterLoader itself).
  const handler = createWorkerHandler();
  const client = WorkerClient.fromHandler(handler);
  const info = await client.init({
    registerDocument,
    baseUrl: 'https://editor.test/',
    fetch: memory.fetch,
    grammarKey: 'js',
  });
  assert.equal(info.language, 'json');
  assert.equal(info.register_key, 'js');

  // Register URL passed directly to init.
  const before = memory.calls.length;
  const extension = createWorkerHandler();
  const extensionClient = WorkerClient.fromHandler(extension);
  const fromUrlInfo = await extensionClient.init({
    registerUrl: 'https://editor.test/semalume.register.json',
    fetch: memory.fetch,
    grammarKey: 'outer',
  });
  assert.equal(fromUrlInfo.language, 'outer');
  assert.ok(memory.calls.length > before);
  assert.ok(memory.calls.slice(before).includes(bundleBase + 'semalume.bundle.json'));

  // Missing key for register-backed init is a ValidationError from the worker.
  const missingHandler = createWorkerHandler();
  const reply = await missingHandler.handle({ id: 7, op: 'init', config: { registerDocument, baseUrl: 'https://editor.test/', fetch: memory.fetch } });
  assert.equal(reply.ok, false);
  assert.equal(reply.error.name, 'ValidationError');
}

async function testVersionedCacheAcrossEditorSessions() {
  const { registerUrl, bundleBase, memory } = await setupEditorServer();
  const storage = new MemoryStorage();
  const register1 = await RegisterLoader.fromUrl(registerUrl, { fetch: memory.fetch, storage });
  const handler1 = createWorkerHandler();
  const client1 = WorkerClient.fromHandler(handler1);
  await client1.init({ register: register1, language: 'js' });
  await client1.setLanguage('outer');
  await register1.loadTheme('dark');
  await register1.loadFormatting('json');

  // A new editor session on the same storage reuses every cached artifact
  // (only the register and bundle manifest are refetched).
  const before = memory.calls.length;
  const register2 = await RegisterLoader.fromUrl(registerUrl, { fetch: memory.fetch, storage });
  const handler2 = createWorkerHandler();
  const client2 = WorkerClient.fromHandler(handler2);
  const info = await client2.init({ register: register2, language: 'js' });
  assert.equal(info.language, 'json');
  await register2.loadTheme('dark');
  await register2.loadFormatting('json');
  const calls = memory.calls.slice(before);
  assert.deepEqual(calls, [registerUrl, bundleBase + 'semalume.bundle.json']);
}

async function main() {
  await testRegisterBackedWorkerEditorFlow();
  await testWorkerRegisterConfigVariants();
  await testVersionedCacheAcrossEditorSessions();
  console.log('ts integration ok');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
