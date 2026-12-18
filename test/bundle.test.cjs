'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const {
  BundleLoader,
  Runtime,
  MissingArtifactError,
  ChecksumError,
  CompatibilityError,
  MemoryStorage,
  FileStorage,
  LocalStorageStorage,
  createDefaultStorage,
  canonicalJson,
  sha256Hex,
  utf8Bytes,
  RUNTIME_VERSION,
  compareVersions,
} = require('../index.js');
const fixture = require('./fixture.cjs');

const INPUT = '{"a": [1, true]}';

async function testCanonicalAndVersionHelpers() {
  assert.equal(canonicalJson({ b: 1, a: [true, null, 'x'] }), '{"a":[true,null,"x"],"b":1}');
  assert.equal(canonicalJson({ b: 0, a: 'é' }), '{"a":"é","b":0}');
  assert.throws(() => canonicalJson(1.5), /non-integer/);
  assert.ok(compareVersions('0.1.4', '0.2.0') < 0);
  assert.ok(compareVersions('1.0.0', '1.0.0') === 0);
  assert.ok(compareVersions('10.0.0', '9.9.9') > 0);

  const packageJson = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8'));
  assert.equal(RUNTIME_VERSION, packageJson.version);

  const base = fixture.loadBaseTexts();
  const grammar = JSON.parse(base.grammarText);
  const withoutGrammar = { ...grammar };
  delete withoutGrammar.checksum;
  delete withoutGrammar.byte_checksum;
  const grammarComputed = 'sha256:' + (await sha256Hex(canonicalJson(withoutGrammar)));
  assert.equal(grammarComputed, grammar.checksum);

  const semantics = JSON.parse(base.semanticsText);
  const withoutSemantics = { ...semantics };
  delete withoutSemantics.checksum;
  const semanticsComputed = 'sha256:' + (await sha256Hex(canonicalJson(withoutSemantics)));
  assert.equal(semanticsComputed, semantics.checksum);
}

async function testPreloadedLoadAndParity() {
  const base = fixture.loadBaseTexts();
  const built = await fixture.buildBundle();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error('network access is forbidden for preloaded bundles');
  };
  let handle;
  try {
    const loader = await BundleLoader.fromPreloaded(built, { runtimeVersion: '0.1.4' });
    handle = await loader.loadLanguage('json');
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(handle.id, 'json');
  assert.equal(handle.version, '1.0.0');
  assert.deepEqual(handle.embedded, []);
  assert.ok(handle.runtime instanceof Runtime);
  const direct = new Runtime(base.grammarText, base.semanticsText);
  assert.equal(handle.semanticTokensJson(INPUT), direct.semanticTokensJson(INPUT));
  assert.equal(handle.tokenizeJson(INPUT), direct.tokenizeJson(INPUT));
  assert.equal(handle.editorTokensJson(INPUT), direct.editorTokensJson(INPUT));
  const stream = handle.tokenize(INPUT);
  assert.equal(stream.tokens.length, direct.tokenize(INPUT).tokens.length);
  assert.equal(handle.vocabulary.parsed.version, '1.0.0');
  assert.equal(handle.checksums.grammar, handle.package.artifacts.grammar.checksum);

  // Preloaded manifest as JSON text is accepted too.
  const textLoader = await BundleLoader.fromPreloaded({
    manifest: JSON.stringify(built.manifest),
    files: built.files,
  });
  const handle2 = await textLoader.loadLanguage('JSON');
  assert.equal(handle2.id, 'json');
}

async function testAliasesAndEmbeddedClosure() {
  const built = await fixture.buildBundle({ languages: ['json', 'outer'] });
  const loader = await BundleLoader.fromPreloaded(built);
  assert.equal(await loader.resolveLanguageId('json'), 'json');
  assert.equal(await loader.resolveLanguageId('JSON'), 'json');
  assert.equal(await loader.resolveLanguageId('outeralias'), 'outer');
  assert.equal(await loader.resolveLanguageId('OT'), 'outer');
  const described = await loader.describeLanguages();
  assert.deepEqual(described.map((item) => item.id), ['json', 'outer']);
  assert.deepEqual(described.find((item) => item.id === 'outer').aliases, ['outeralias', 'ot']);

  const outer = await loader.loadLanguage('outeralias');
  assert.equal(outer.id, 'outer');
  assert.deepEqual(outer.embedded, ['json']);
  const tokens = JSON.parse(outer.semanticTokensJson(INPUT));
  assert.equal(tokens.kind, 'semalume.semantic-tokens');
  assert.ok(tokens.data.length > 0);
  const jsonHandle = await loader.loadLanguage('json');
  assert.equal(jsonHandle.semanticTokensJson(INPUT), new Runtime(
    fixture.loadBaseTexts().grammarText,
    fixture.loadBaseTexts().semanticsText
  ).semanticTokensJson(INPUT));
}

async function testFromFileUrlAndDirectory() {
  const built = await fixture.buildBundle({ languages: ['json', 'outer'] });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'semalume-ts-bundle-'));
  try {
    const manifestPath = fixture.writeBundleToDirectory(dir, built);
    const urlLoader = await BundleLoader.fromUrl(pathToFileURL(manifestPath).href);
    const urlHandle = await urlLoader.loadLanguage('json');
    const direct = new Runtime(fixture.loadBaseTexts().grammarText, fixture.loadBaseTexts().semanticsText);
    assert.equal(urlHandle.semanticTokensJson(INPUT), direct.semanticTokensJson(INPUT));

    const pathLoader = await BundleLoader.fromPath(manifestPath);
    const pathHandle = await pathLoader.loadLanguage('json');
    assert.equal(pathHandle.semanticTokensJson(INPUT), direct.semanticTokensJson(INPUT));

    const dirLoader = await BundleLoader.fromDirectory(dir);
    const dirHandle = await dirLoader.loadLanguage('outer');
    assert.deepEqual(dirHandle.embedded, ['json']);
    assert.deepEqual(
      JSON.parse(dirHandle.semanticTokensJson(INPUT)).data,
      JSON.parse(direct.semanticTokensJson(INPUT)).data
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function testLoadFromEntryUrls() {
  const built = await fixture.buildBundle({ includeUrls: true });
  const urlMap = {};
  const ref = built.manifest.entries.find((entry) => entry.id === 'json');
  for (const role of ['package', 'grammar', 'semantics']) {
    urlMap[ref.urls[role]] = built.files[ref.files[role]];
  }
  const memory = fixture.createMemoryFetch(urlMap);
  const loader = await BundleLoader.fromPreloaded(
    { manifest: built.manifest, files: { 'vocabulary.json': built.files['vocabulary.json'] } },
    { fetch: memory.fetch }
  );
  const handle = await loader.loadLanguage('json');
  const direct = new Runtime(fixture.loadBaseTexts().grammarText, fixture.loadBaseTexts().semanticsText);
  assert.equal(handle.semanticTokensJson(INPUT), direct.semanticTokensJson(INPUT));
  for (const role of ['package', 'grammar', 'semantics']) {
    assert.ok(memory.calls.includes(ref.urls[role]), `expected ${role} fetched from content-addressed url`);
    assert.ok(ref.urls[role].includes('/objects/sha256/'));
  }

  // Tampered content-addressed URL digest (json itself changed, re-signed).
  const badManifest = JSON.parse(JSON.stringify(built.manifest));
  const badRef = badManifest.entries.find((entry) => entry.id === 'json');
  const originalUrl = badRef.urls.grammar;
  badRef.urls.grammar = originalUrl.replace(/objects\/sha256\/[0-9a-f]{64}\//, 'objects/sha256/' + '0'.repeat(64) + '/');
  await fixture.signManifest(badManifest);
  const badMemory = fixture.createMemoryFetch({
    [badRef.urls.package]: built.files[badRef.files.package],
    [badRef.urls.grammar]: built.files[badRef.files.grammar],
    [badRef.urls.semantics]: built.files[badRef.files.semantics],
  });
  const badLoader = await BundleLoader.fromPreloaded(
    { manifest: badManifest, files: { 'vocabulary.json': built.files['vocabulary.json'] } },
    { fetch: badMemory.fetch }
  );
  await assert.rejects(
    () => badLoader.loadLanguage('json'),
    (error) =>
      error instanceof ChecksumError &&
      /content-addressed URL digest mismatch/i.test(error.message) &&
      error.message.includes('json@1.0.0')
  );
}

async function testChecksumFailures() {
  // Exact-byte digest mismatch (file_sha256).
  const tamperedBytes = await fixture.buildBundle();
  const grammarPath = 'languages/json/json.parg.json';
  tamperedBytes.files[grammarPath] += ' ';
  const loaderBytes = await BundleLoader.fromPreloaded(tamperedBytes);
  await assert.rejects(
    () => loaderBytes.loadLanguage('json'),
    (error) =>
      error instanceof ChecksumError &&
      /checksum mismatch/i.test(error.message) &&
      error.message.includes('json@1.0.0') &&
      error.message.includes('grammar')
  );

  // Canonical artifact checksum mismatch even when file_sha256 matches bytes.
  const alteredCanonical = await fixture.buildBundle();
  const grammar = JSON.parse(alteredCanonical.files[grammarPath]);
  grammar.grammar = 'JsonAltered';
  const alteredGrammarText = JSON.stringify(grammar);
  alteredCanonical.files[grammarPath] = alteredGrammarText;
  const alteredRef = alteredCanonical.manifest.entries.find((entry) => entry.id === 'json');
  alteredRef.file_sha256.grammar = await fixture.shaPrefixed(alteredGrammarText);
  await fixture.signManifest(alteredCanonical.manifest);
  const loaderCanonical = await BundleLoader.fromPreloaded(alteredCanonical);
  await assert.rejects(
    () => loaderCanonical.loadLanguage('json'),
    (error) =>
      error instanceof ChecksumError &&
      /checksum mismatch/i.test(error.message) &&
      /grammar/.test(error.message) &&
      error.message.includes('json@1.0.0')
  );

  // Manifest checksum mismatch.
  const badManifestFixture = await fixture.buildBundle();
  badManifestFixture.manifest.bundle_version = '1.0.1';
  await assert.rejects(
    () => BundleLoader.fromPreloaded(badManifestFixture),
    (error) =>
      error instanceof ChecksumError &&
      /manifest checksum mismatch/i.test(error.message) &&
      error.message.includes('bundle 1.0.1')
  );

  // Vocabulary byte digest mismatch.
  const badVocabulary = await fixture.buildBundle();
  badVocabulary.manifest.vocabulary.sha256 = 'sha256:' + '0'.repeat(64);
  await fixture.signManifest(badVocabulary.manifest);
  const loaderVocab = await BundleLoader.fromPreloaded(badVocabulary);
  await assert.rejects(
    () => loaderVocab.loadLanguage('json'),
    (error) => error instanceof ChecksumError && /vocabulary/.test(error.message)
  );
}

async function testCompatibilityFailures() {
  const compat = await fixture.buildBundle({ runtimeCompat: { min: '0.2.0', max: '1.0.0' } });
  await assert.rejects(
    () => BundleLoader.fromPreloaded(compat, { runtimeVersion: '0.1.4' }),
    (error) =>
      error instanceof CompatibilityError &&
      error.message.includes('bundle 1.0.0 requires runtime >= 0.2.0, < 1.0.0; this runtime is 0.1.4')
  );
  await assert.rejects(
    () => BundleLoader.fromPreloaded(compat, { runtimeVersion: '1.0.0' }),
    (error) =>
      error instanceof CompatibilityError &&
      error.message.includes('requires runtime >= 0.2.0, < 1.0.0; this runtime is 1.0.0')
  );

  const vocabMismatch = await fixture.buildBundle({ vocabularyVersion: '2.0.0' });
  const loaderVocab = await BundleLoader.fromPreloaded(vocabMismatch);
  await assert.rejects(
    () => loaderVocab.loadLanguage('json'),
    (error) =>
      error instanceof CompatibilityError &&
      /vocabulary version mismatch/i.test(error.message) &&
      error.message.includes('2.0.0') &&
      error.message.includes('1.0.0')
  );

  const semanticsMismatch = await fixture.buildBundle({ semanticsVocabularyVersion: '2.0.0' });
  const loaderSemantics = await BundleLoader.fromPreloaded(semanticsMismatch);
  await assert.rejects(
    () => loaderSemantics.loadLanguage('json'),
    (error) =>
      error instanceof CompatibilityError &&
      /vocabulary version mismatch/i.test(error.message) &&
      error.message.includes('2.0.0') &&
      error.message.includes('1.0.0')
  );

  const schemaMismatch = await fixture.buildBundle({ schemaVersions: { json: '2.0.0' } });
  await assert.rejects(
    () => BundleLoader.fromPreloaded(schemaMismatch),
    (error) =>
      error instanceof CompatibilityError &&
      error.message.includes(
        'language json 1.0.0 declares schema_version 2.0.0; supported major versions: 1'
      )
  );

  const bundleSchemaMismatch = await fixture.buildBundle({ manifestSchemaVersion: '2.0.0' });
  await assert.rejects(
    () => BundleLoader.fromPreloaded(bundleSchemaMismatch),
    (error) =>
      error instanceof CompatibilityError &&
      error.message.includes('bundle 1.0.0') &&
      error.message.includes('schema_version 2.0.0') &&
      error.message.includes('supported major versions: 1')
  );
}

async function testMissingArtifacts() {
  const baseBuilt = await fixture.buildBundle();
  const loader = await BundleLoader.fromPreloaded(baseBuilt);
  await assert.rejects(
    () => loader.loadLanguage('nope'),
    (error) =>
      error instanceof MissingArtifactError &&
      error.message.includes('missing artifact nope') &&
      error.message.includes('semalume data install nope')
  );

  const missingFile = await fixture.buildBundle();
  delete missingFile.files['languages/json/json.parg.json'];
  const missingLoader = await BundleLoader.fromPreloaded(missingFile);
  await assert.rejects(
    () => missingLoader.loadLanguage('json'),
    (error) =>
      error instanceof MissingArtifactError &&
      error.message.includes('missing artifact json@1.0.0') &&
      error.message.includes('grammar') &&
      error.message.includes('semalume data install json')
  );

  const incomplete = await fixture.buildBundle({ languages: ['outer'] });
  await assert.rejects(
    () => BundleLoader.fromPreloaded(incomplete),
    (error) =>
      error instanceof CompatibilityError &&
      error.message.includes('outer') &&
      error.message.includes('json') &&
      /embedded closure/i.test(error.message)
  );

  const missingManifest = fixture.createMemoryFetch({});
  await assert.rejects(
    () => BundleLoader.fromUrl('https://bundle.test/semalume.bundle.json', { fetch: missingManifest.fetch }),
    (error) =>
      error instanceof MissingArtifactError &&
      error.message.includes('semalume.bundle.json') &&
      error.message.includes('semalume data fetch')
  );
}

async function setupFetchServer(manifestUrl, built) {
  const urlMap = {};
  const memory = fixture.createMemoryFetch(urlMap);
  memory.setUrl(manifestUrl, JSON.stringify(built.manifest));
  for (const [relativePath, text] of Object.entries(built.files)) {
    memory.setUrl('https://bundle.test/' + relativePath, text);
  }
  return memory;
}

async function testVersionedCacheInvalidation() {
  const storage = new MemoryStorage();
  const manifestUrl = 'https://bundle.test/semalume.bundle.json';
  const builtV1 = await fixture.buildBundle({ bundleVersion: '1.0.0' });
  const memory = await setupFetchServer(manifestUrl, builtV1);

  const loader1 = await BundleLoader.fromUrl(manifestUrl, { fetch: memory.fetch, storage });
  const handle1 = await loader1.loadLanguage('json');
  const artifactCalls = memory.calls.filter((url) => url !== manifestUrl);
  assert.equal(artifactCalls.length, 4, 'first load fetches package, grammar, semantics, vocabulary');
  const keysAfterFirst = await storage.keys();
  assert.ok(keysAfterFirst.some((key) => key.startsWith('semalume:bundle:1.0.0:')));
  assert.ok(keysAfterFirst.includes('semalume:active-bundle'));

  // Same bundle version/checksum: manifest revalidated via fetch, artifacts from cache.
  const beforeSecond = memory.calls.length;
  const loader2 = await BundleLoader.fromUrl(manifestUrl, { fetch: memory.fetch, storage });
  const handle2 = await loader2.loadLanguage('json');
  assert.deepEqual(memory.calls.slice(beforeSecond), [manifestUrl]);
  assert.equal(handle2.semanticTokensJson(INPUT), handle1.semanticTokensJson(INPUT));

  // New bundle_version invalidates the previous namespace and refetches artifacts.
  const builtV2 = await fixture.buildBundle({ bundleVersion: '1.1.0' });
  memory.setUrl(manifestUrl, JSON.stringify(builtV2.manifest));
  const beforeV2 = memory.calls.length;
  const loader3 = await BundleLoader.fromUrl(manifestUrl, { fetch: memory.fetch, storage });
  const handle3 = await loader3.loadLanguage('json');
  const v2Calls = memory.calls.slice(beforeV2);
  assert.equal(v2Calls[0], manifestUrl);
  assert.equal(v2Calls.length, 5, 'manifest plus all four artifacts refetched after version change');
  const keysAfterV2 = await storage.keys();
  assert.ok(!keysAfterV2.some((key) => key.startsWith('semalume:bundle:1.0.0:')));
  assert.ok(keysAfterV2.some((key) => key.startsWith('semalume:bundle:1.1.0:')));
  assert.equal(handle3.semanticTokensJson(INPUT), handle1.semanticTokensJson(INPUT));

  // Cached bytes are reverified on every load: corrupt one cache entry, the
  // loader must discard it and refetch.
  const freshStorage = new MemoryStorage();
  const freshBuilt = await fixture.buildBundle({ bundleVersion: '1.0.0' });
  const freshMemory = await setupFetchServer(manifestUrl, freshBuilt);
  const freshLoader1 = await BundleLoader.fromUrl(manifestUrl, { fetch: freshMemory.fetch, storage: freshStorage });
  await freshLoader1.loadLanguage('json');
  const grammarRel = 'languages/json/json.parg.json';
  const keys = await freshStorage.keys();
  const grammarKey = keys.find((key) => key.endsWith(':file:' + grammarRel));
  assert.ok(grammarKey, 'grammar cache key present');
  const originalCached = await freshStorage.get(grammarKey);
  await freshStorage.set(grammarKey, originalCached + ' ');
  const beforeCorruptReload = freshMemory.calls.length;
  const freshLoader2 = await BundleLoader.fromUrl(manifestUrl, { fetch: freshMemory.fetch, storage: freshStorage });
  await freshLoader2.loadLanguage('json');
  const corruptReloadCalls = freshMemory.calls.slice(beforeCorruptReload);
  assert.equal(corruptReloadCalls[0], manifestUrl);
  assert.equal(
    corruptReloadCalls.filter((url) => url.endsWith(grammarRel)).length,
    1,
    'corrupt cached grammar refetched'
  );
  assert.equal(await freshStorage.get(grammarKey), freshBuilt.files[grammarRel]);
}

async function testFileStoragePersistsAcrossReloads() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'semalume-ts-cache-'));
  try {
    const storage = new FileStorage(path.join(dir, 'basic'));
    await storage.set('a:b', 'one');
    assert.equal(await storage.get('a:b'), 'one');
    const reopened = new FileStorage(path.join(dir, 'basic'));
    assert.equal(await reopened.get('a:b'), 'one');
    assert.deepEqual(await reopened.keys(), ['a:b']);
    await reopened.delete('a:b');
    assert.equal(await reopened.get('a:b'), null);

    const cacheDir = path.join(dir, 'cache');
    const manifestUrl = 'https://bundle.test/semalume.bundle.json';
    const built = await fixture.buildBundle();
    const memory = await setupFetchServer(manifestUrl, built);
    const loaderA = await BundleLoader.fromUrl(manifestUrl, {
      fetch: memory.fetch,
      storage: new FileStorage(cacheDir),
    });
    const handleA = await loaderA.loadLanguage('json');
    const beforeB = memory.calls.length;
    const loaderB = await BundleLoader.fromUrl(manifestUrl, {
      fetch: memory.fetch,
      storage: new FileStorage(cacheDir),
    });
    const handleB = await loaderB.loadLanguage('json');
    assert.deepEqual(memory.calls.slice(beforeB), [manifestUrl]);
    assert.equal(handleB.semanticTokensJson(INPUT), handleA.semanticTokensJson(INPUT));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function testLocalStorageAndDefaultStorage() {
  const map = new Map();
  const fakeLocalStorage = {
    get length() {
      return map.size;
    },
    key(index) {
      return Array.from(map.keys())[index] !== undefined ? Array.from(map.keys())[index] : null;
    },
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
  const storage = new LocalStorageStorage(fakeLocalStorage);
  await storage.set('k1', 'v1');
  await storage.set('k2', 'v2');
  assert.equal(await storage.get('k1'), 'v1');
  assert.deepEqual((await storage.keys()).sort(), ['k1', 'k2']);
  await storage.delete('k1');
  assert.equal(await storage.get('k1'), null);
  assert.deepEqual(await storage.keys(), ['k2']);
  assert.ok(createDefaultStorage() instanceof MemoryStorage);
}

async function main() {
  await testCanonicalAndVersionHelpers();
  await testPreloadedLoadAndParity();
  await testAliasesAndEmbeddedClosure();
  await testFromFileUrlAndDirectory();
  await testLoadFromEntryUrls();
  await testChecksumFailures();
  await testCompatibilityFailures();
  await testMissingArtifacts();
  await testVersionedCacheInvalidation();
  await testFileStoragePersistsAcrossReloads();
  await testLocalStorageAndDefaultStorage();
  console.log('ts bundle ok');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
