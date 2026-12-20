'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const {
  RegisterLoader,
  RegistryLoader,
  BundleLoader,
  Runtime,
  MissingArtifactError,
  ChecksumError,
  CompatibilityError,
  ValidationError,
  MemoryStorage,
  canonicalJson,
  sha256Hex,
  parseVersionString,
  parseVersionConstraint,
} = require('../index.js');
const fixture = require('./fixture.cjs');

const INPUT = '{"a": [1, true]}';

async function withRegisterChecksum(register) {
  const without = { ...register };
  delete without.checksum;
  register.checksum = 'sha256:' + (await sha256Hex(canonicalJson(without)));
  return register;
}

async function testRegisterValidation() {
  const base = { kind: 'semalume.register', schema_version: '1.0.0' };
  await assert.rejects(
    () => RegisterLoader.fromPreloaded({ ...base, kind: 'other' }),
    (error) => error instanceof ValidationError && /kind/.test(error.message)
  );
  await assert.rejects(
    () => RegisterLoader.fromPreloaded({ kind: 'semalume.register' }),
    (error) => error instanceof ValidationError && /schema_version/.test(error.message)
  );
  await assert.rejects(
    () => RegisterLoader.fromPreloaded({ ...base, schema_version: '2.0.0' }),
    (error) => error instanceof CompatibilityError && /schema_version 2\.0\.0/.test(error.message)
  );
  await assert.rejects(
    () => RegisterLoader.fromPreloaded({ ...base, extra: true }),
    (error) => error instanceof ValidationError && /unexpected property/.test(error.message)
  );
  await assert.rejects(
    () => RegisterLoader.fromPreloaded({ ...base, sources: { s: { kind: 'nope' } } }),
    (error) => error instanceof ValidationError && /unsupported kind/.test(error.message)
  );
  await assert.rejects(
    () => RegisterLoader.fromPreloaded({ ...base, default_source: 'missing' }),
    (error) => error instanceof ValidationError && /default_source/.test(error.message)
  );
  await assert.rejects(
    () =>
      RegisterLoader.fromPreloaded({
        ...base,
        sources: { official: { kind: 'bundle', manifest: 'https://x.test/b.json' } },
        grammars: { json: { id: 'json', source: 'typo' } },
      }),
    (error) => error instanceof ValidationError && /unknown source/.test(error.message)
  );
  await assert.rejects(
    () => RegisterLoader.fromPreloaded({ ...base, grammars: { json: 'json' } }),
    (error) => error instanceof ValidationError && /no default_source/.test(error.message)
  );
  await assert.rejects(
    () =>
      RegisterLoader.fromPreloaded({
        ...base,
        default_source: 'official',
        sources: { official: { kind: 'bundle', manifest: 'https://x.test/b.json' } },
        grammars: { json: { version: 'not-a-version' } },
      }),
    (error) => error instanceof ValidationError && /invalid .*version/.test(error.message)
  );
  await assert.rejects(
    () =>
      RegisterLoader.fromPreloaded({
        ...base,
        grammars: { json: { source: { kind: 'bundle', manifest: 'u', extra: 1 } } },
      }),
    (error) => error instanceof ValidationError && /unexpected property/.test(error.message)
  );
  await assert.rejects(
    () =>
      RegisterLoader.fromPreloaded({
        ...base,
        sources: { s: { kind: 'bundle', manifest: 'https://x.test/b.json' } },
        grammars: { 'bad key': { id: 'json', source: 's' } },
      }),
    (error) => error instanceof ValidationError && /key/.test(error.message)
  );

  // Optional canonical checksum over the register document.
  const checked = await withRegisterChecksum({
    kind: 'semalume.register',
    schema_version: '1.0.0',
    grammars: {},
  });
  const loaded = await RegisterLoader.fromPreloaded(checked);
  assert.equal(loaded.register.checksum, checked.checksum);
  await assert.rejects(
    () => RegisterLoader.fromPreloaded({ ...checked, title: 'changed' }),
    (error) => error instanceof ChecksumError && /register checksum mismatch/.test(error.message)
  );
  await assert.rejects(
    () => RegisterLoader.fromPreloaded({ ...base, checksum: 'sha256:abc' }),
    (error) => error instanceof ValidationError && /checksum/.test(error.message)
  );

  // Relative source locations need a register location / baseUrl.
  const relative = await RegisterLoader.fromPreloaded({
    ...base,
    sources: { local: { kind: 'bundle', manifest: './semalume.bundle.json' } },
    default_source: 'local',
  });
  await assert.rejects(
    () => relative.loadGrammar('json'),
    (error) => error instanceof ValidationError && /relative/.test(error.message)
  );

  // Missing register location fetch.
  const empty = fixture.createMemoryFetch({});
  await assert.rejects(
    () => RegisterLoader.fromUrl('https://reg.test/semalume.register.json', { fetch: empty.fetch }),
    (error) => error instanceof MissingArtifactError && /register/.test(error.message)
  );

  // Unknown key without default_source.
  const noDefault = await RegisterLoader.fromPreloaded({
    ...base,
    sources: { local: { kind: 'bundle', manifest: 'https://reg.test/semalume.bundle.json' } },
    grammars: { js: { id: 'json', source: 'local' } },
  });
  await assert.rejects(
    () => noDefault.loadGrammar('nope'),
    (error) =>
      error instanceof MissingArtifactError &&
      /no grammars key "nope" and no default_source/.test(error.message)
  );
}

async function testRegisterLazyBundleDownload() {
  const built = await fixture.buildBundle({
    languages: ['json', 'outer'],
    themes: ['base16.dark'],
    formatting: ['json'],
  });
  const register = {
    kind: 'semalume.register',
    schema_version: '1.0.0',
    id: 'test-register',
    title: 'Test register',
    default_source: 'local',
    sources: { local: { kind: 'bundle', manifest: './bundle/semalume.bundle.json' } },
    grammars: { js: { id: 'json', source: 'local' }, 'my-outer': { id: 'outer' } },
    themes: { dark: { id: 'base16.dark' } },
    formatting: { json: { id: 'json' } },
  };
  const registerUrl = 'https://reg.test/semalume.register.json';
  const bundleBase = 'https://reg.test/bundle/';
  const urlMap = {};
  urlMap[registerUrl] = JSON.stringify(register);
  urlMap[bundleBase + 'semalume.bundle.json'] = JSON.stringify(built.manifest);
  for (const [relativePath, text] of Object.entries(built.files)) {
    urlMap[bundleBase + relativePath] = text;
  }
  const memory = fixture.createMemoryFetch(urlMap);
  const loader = await RegisterLoader.fromUrl(registerUrl, { fetch: memory.fetch });
  assert.deepEqual(memory.calls, [registerUrl], 'loading the register fetches only the register');

  const described = loader.describe();
  assert.equal(described.id, 'test-register');
  assert.equal(described.location, registerUrl);
  assert.deepEqual(described.sources, [{ name: 'local', kind: 'bundle' }]);
  assert.equal(described.default_source, 'local');
  assert.deepEqual(described.grammars.js, { id: 'json', version: null, source: 'local' });
  assert.deepEqual(described.grammars['my-outer'], { id: 'outer', version: null, source: 'local' });
  assert.deepEqual(described.themes.dark, { id: 'base16.dark', version: null, source: 'local' });
  assert.equal(loader.has('language', 'js'), true);
  assert.equal(loader.has('language', 'python'), false);

  const base = fixture.loadBaseTexts();
  const direct = new Runtime(base.grammarText, base.semanticsText);
  const handle = await loader.loadGrammar('js');
  assert.equal(handle.id, 'json');
  assert.equal(handle.version, '1.0.0');
  assert.equal(handle.tokenizeJson(INPUT), direct.tokenizeJson(INPUT));

  const afterFirst = memory.calls.slice(1);
  assert.ok(afterFirst.includes(bundleBase + 'semalume.bundle.json'));
  assert.ok(afterFirst.some((url) => url.endsWith('/vocabulary.json')));
  assert.ok(afterFirst.some((url) => url.endsWith('json.parg.json')));
  assert.ok(!afterFirst.some((url) => url.includes('/outer/')));
  assert.ok(!afterFirst.some((url) => url.includes('/themes/')));
  assert.ok(!afterFirst.some((url) => url.includes('/formatting/')));

  const again = await loader.loadGrammar('js');
  assert.equal(again, handle, 'repeated key loads return the memoized handle');

  const beforeOuter = memory.calls.length;
  const outer = await loader.loadGrammar('my-outer');
  assert.equal(outer.id, 'outer');
  assert.deepEqual(outer.embedded, ['json']);
  const outerCalls = memory.calls.slice(beforeOuter);
  assert.ok(outerCalls.some((url) => url.includes('/outer/')));
  assert.ok(
    !outerCalls.some((url) => url.includes('/languages/json/')),
    'embedded json closure is reused from the memoized roles'
  );
  assert.ok(JSON.parse(outer.tokenizeJson(INPUT)).tokens.length > 0);

  // Unlisted key falls back to default_source by artifact id.
  const beforeFallback = memory.calls.length;
  const fallback = await loader.loadGrammar('json');
  assert.equal(fallback.id, 'json');
  assert.equal(fallback.tokenizeJson(INPUT), direct.tokenizeJson(INPUT));
  assert.equal(memory.calls.length, beforeFallback, 'fallback key reuses loaded artifacts');

  const themeText = fixture.readText('build/artifacts/themes/base16.dark.smlt.json');
  const theme = await loader.loadTheme('dark');
  assert.equal(theme.kind, 'theme');
  assert.equal(theme.id, 'base16.dark');
  assert.equal(theme.version, '1.0.0');
  assert.equal(theme.text, themeText);
  assert.equal(theme.parsed.kind, 'semalume.theme');
  assert.equal(theme.checksum, theme.parsed.checksum);
  assert.equal(handle.renderHtml(INPUT, theme.text), direct.renderHtml(INPUT, themeText));

  const formattingText = fixture.readText('build/artifacts/formatting/json.smlf.json');
  const formatting = await loader.loadFormatting('json');
  assert.equal(formatting.kind, 'formatting');
  assert.equal(formatting.id, 'json');
  assert.equal(formatting.text, formattingText);
  assert.equal(formatting.parsed.kind, 'semalume.formatting');
  assert.equal(
    handle.formatJson(INPUT, formatting.text),
    direct.formatJson(INPUT, formattingText)
  );

  // Unknown key with a default_source is looked up in that source by id.
  await assert.rejects(
    () => loader.loadGrammar('not-a-language'),
    (error) => error instanceof MissingArtifactError && /missing artifact not-a-language/.test(error.message)
  );
}

async function testRegistrySource() {
  const info = await fixture.buildRegistry({
    languages: ['json'],
    themes: ['base16.dark'],
  });
  const registryUrl = 'https://registry.test/index.json';
  const registerUrl = 'https://registry.test/semalume.register.json';
  const urlMap = fixture.registryFetchMap(info);
  const memory = fixture.createMemoryFetch(urlMap);
  memory.setUrl(registryUrl, JSON.stringify(info.registry));
  const register = {
    kind: 'semalume.register',
    schema_version: '1.0.0',
    default_source: 'official',
    sources: { official: { kind: 'registry', index: './index.json' } },
    grammars: { js: { id: 'json', source: 'official' } },
    themes: { dark: { id: 'base16.dark' } },
  };
  memory.setUrl(registerUrl, JSON.stringify(register));

  const loader = await RegisterLoader.fromUrl(registerUrl, { fetch: memory.fetch });
  assert.deepEqual(memory.calls, [registerUrl]);
  const handle = await loader.loadGrammar('js');
  assert.equal(handle.id, 'json');
  const base = fixture.loadBaseTexts();
  const direct = new Runtime(base.grammarText, base.semanticsText);
  assert.equal(handle.tokenizeJson(INPUT), direct.tokenizeJson(INPUT));

  const calls = memory.calls;
  assert.ok(calls.includes(registryUrl));
  assert.ok(calls.includes(info.registry.vocabulary.url));
  const jsonEntry = info.registry.artifacts.find((ref) => ref.kind === 'language' && ref.id === 'json');
  for (const role of ['package', 'grammar', 'semantics']) {
    assert.ok(
      calls.includes(jsonEntry.urls[role]),
      `expected registry ${role} fetched from its content-addressed url`
    );
  }
  assert.ok(!calls.some((url) => url.includes('/bundles/')), 'registry source never fetches bundle artifacts');

  const theme = await loader.loadTheme('dark');
  assert.equal(theme.id, 'base16.dark');
  assert.equal(theme.parsed.kind, 'semalume.theme');
  const themeEntry = info.registry.artifacts.find((ref) => ref.kind === 'theme' && ref.id === 'base16.dark');
  assert.ok(memory.calls.includes(themeEntry.urls.theme));

  // Direct registry loader use (lazy index fetch, no register).
  const registryMemory = fixture.createMemoryFetch(urlMap);
  registryMemory.setUrl(registryUrl, JSON.stringify(info.registry));
  const directRegistry = await RegistryLoader.fromUrl(registryUrl, { fetch: registryMemory.fetch });
  const directHandle = await directRegistry.loadLanguage('json');
  assert.equal(directHandle.id, 'json');
  assert.ok(directRegistry.entries().length >= 2);

  // Tampered artifact bytes fail verification.
  const tamperedMap = fixture.registryFetchMap(info);
  tamperedMap[jsonEntry.urls.grammar] += ' ';
  const tamperMemory = fixture.createMemoryFetch(tamperedMap);
  tamperMemory.setUrl(registryUrl, JSON.stringify(info.registry));
  const tamperedLoader = await RegistryLoader.fromUrl(registryUrl, { fetch: tamperMemory.fetch });
  await assert.rejects(
    () => tamperedLoader.loadLanguage('json'),
    (error) => error instanceof ChecksumError && /grammar/.test(error.message)
  );
}

async function testRegistryValidation() {
  const info = await fixture.buildRegistry({ languages: ['json'], themes: ['base16.dark'] });
  const clone = () => JSON.parse(JSON.stringify(info.registry));
  await assert.rejects(
    () => RegistryLoader.fromPreloaded({ ...clone(), kind: 'other' }),
    (error) => error instanceof ValidationError && /kind/.test(error.message)
  );
  await assert.rejects(
    () => RegistryLoader.fromPreloaded({ ...clone(), registry_version: 'nope' }),
    (error) => error instanceof ValidationError && /registry_version/.test(error.message)
  );
  await assert.rejects(
    () => RegistryLoader.fromPreloaded({ ...clone(), vocabulary: undefined }),
    (error) => error instanceof ValidationError && /vocabulary/.test(error.message)
  );
  const unsorted = clone();
  unsorted.artifacts.reverse();
  await assert.rejects(
    () => RegistryLoader.fromPreloaded(unsorted),
    (error) => error instanceof ValidationError && /sorted/.test(error.message)
  );
  const duplicated = clone();
  duplicated.artifacts = [duplicated.artifacts[0], ...duplicated.artifacts];
  await assert.rejects(
    () => RegistryLoader.fromPreloaded(duplicated),
    (error) => error instanceof ValidationError && /duplicate/.test(error.message)
  );
  const badChecksum = clone();
  badChecksum.artifacts[0].checksum = 'nope';
  await assert.rejects(
    () => RegistryLoader.fromPreloaded(badChecksum),
    (error) => error instanceof ValidationError && /checksum/.test(error.message)
  );

  const incompatible = clone();
  incompatible.bundles = [{ ...incompatible.bundles[0], runtime_compat: { min: '9.0.0' } }];
  await assert.rejects(
    () => RegistryLoader.fromPreloaded(incompatible),
    (error) => error instanceof CompatibilityError && /runtime/.test(error.message)
  );

  const incomplete = clone();
  const languageEntry = incomplete.artifacts.find((ref) => ref.kind === 'language');
  languageEntry.embedded = ['missing-lang'];
  await assert.rejects(
    () => RegistryLoader.fromPreloaded(incomplete),
    (error) => error instanceof CompatibilityError && /embedded closure/.test(error.message)
  );

  const missingIndex = fixture.createMemoryFetch({});
  await assert.rejects(
    () => RegistryLoader.fromUrl('https://registry.test/index.json', { fetch: missingIndex.fetch }),
    (error) => error instanceof MissingArtifactError && /registry index/.test(error.message)
  );
}

async function testRegistryMirrors() {
  const info = await fixture.buildRegistry({ languages: ['json'] });
  const registryUrl = 'https://registry.test/index.json';
  const jsonEntry = info.registry.artifacts.find((ref) => ref.kind === 'language');
  const grammarUrl = jsonEntry.urls.grammar;
  const grammarHex = jsonEntry.file_sha256.grammar.replace(/^sha256:/, '');
  const grammarBasename = grammarUrl.split('/').pop();
  const mirrorBase = 'https://mirror.test/data';
  const mirrorGrammarUrl = `${mirrorBase}/objects/sha256/${grammarHex}/${grammarBasename}`;

  const urlMap = fixture.registryFetchMap(info);
  const grammarText = urlMap[grammarUrl];
  delete urlMap[grammarUrl];
  urlMap[mirrorGrammarUrl] = grammarText;
  const memory = fixture.createMemoryFetch(urlMap);
  memory.setUrl(registryUrl, JSON.stringify(info.registry));
  const loader = await RegistryLoader.fromUrl(registryUrl, {
    fetch: memory.fetch,
    mirrors: [mirrorBase],
  });
  const handle = await loader.loadLanguage('json');
  assert.equal(handle.id, 'json');
  assert.ok(memory.calls.includes(mirrorGrammarUrl));

  // Index mirror fallback when the primary index is unavailable.
  const mirrorMap = fixture.registryFetchMap(info);
  const mirrorIndex = `${mirrorBase}/index.json`;
  mirrorMap[mirrorIndex] = JSON.stringify(info.registry);
  const memory2 = fixture.createMemoryFetch(mirrorMap);
  const loader2 = await RegistryLoader.fromUrl(registryUrl, {
    fetch: memory2.fetch,
    mirrors: [mirrorBase],
  });
  const handle2 = await loader2.loadLanguage('json');
  assert.equal(handle2.id, 'json');
  assert.deepEqual(memory2.calls.slice(0, 2), [registryUrl, mirrorIndex]);
}

async function testVersionConstraints() {
  const parsed = (text) => parseVersionString(text);
  assert.equal(parseVersionConstraint('*').matches(parsed('9.9.9')), true);
  assert.equal(parseVersionConstraint('^1.2.3').matches(parsed('1.9.0')), true);
  assert.equal(parseVersionConstraint('^1.2.3').matches(parsed('2.0.0')), false);
  assert.equal(parseVersionConstraint('~1.2.3').matches(parsed('1.2.9')), true);
  assert.equal(parseVersionConstraint('~1.2.3').matches(parsed('1.3.0')), false);
  assert.equal(parseVersionConstraint('>=1.0.0, <2.0.0, !=1.5.0').matches(parsed('1.5.0')), false);
  assert.equal(parseVersionConstraint('>=1.0.0, <2.0.0, !=1.5.0').matches(parsed('1.6.0')), true);
  assert.equal(parseVersionConstraint('=1.0.0').matches(parsed('1.0.0')), true);
  assert.throws(() => parseVersionConstraint('banana'), ValidationError);

  const built100 = await fixture.buildBundle({
    languages: ['json'],
    includeUrls: true,
    urlsBase: 'https://cdn.test',
    languageVersions: { json: '1.0.0' },
  });
  const built120 = await fixture.buildBundle({
    languages: ['json'],
    includeUrls: true,
    urlsBase: 'https://cdn.test',
    languageVersions: { json: '1.2.0' },
  });
  const built200 = await fixture.buildBundle({
    languages: ['json'],
    includeUrls: true,
    urlsBase: 'https://cdn.test',
    languageVersions: { json: '2.0.0' },
  });
  const info = await fixture.buildRegistry({
    built: built100,
    extraBundles: [built120, built200],
    urlsBase: 'https://cdn.test',
  });
  const registryUrl = 'https://registry.test/index.json';
  const memory = fixture.createMemoryFetch(fixture.registryFetchMap(info));
  memory.setUrl(registryUrl, JSON.stringify(info.registry));
  const register = {
    kind: 'semalume.register',
    schema_version: '1.0.0',
    default_source: 'official',
    sources: { official: { kind: 'registry', index: registryUrl } },
    grammars: {
      pin: { id: 'json', version: '1.0.0' },
      caret: { id: 'json', version: '^1.0.0' },
      tilde: { id: 'json', version: '~1.0.0' },
      range: { id: 'json', version: '>=1.1.0, <2.0.0' },
      latest: { id: 'json' },
      impossible: { id: 'json', version: '^3.0.0' },
    },
  };
  const loader = await RegisterLoader.fromPreloaded(register, { fetch: memory.fetch });
  assert.equal((await loader.loadGrammar('pin')).version, '1.0.0');
  assert.equal((await loader.loadGrammar('caret')).version, '1.2.0');
  assert.equal((await loader.loadGrammar('tilde')).version, '1.0.0');
  assert.equal((await loader.loadGrammar('range')).version, '1.2.0');
  assert.equal((await loader.loadGrammar('latest')).version, '2.0.0');
  await assert.rejects(
    () => loader.loadGrammar('impossible'),
    (error) =>
      error instanceof MissingArtifactError &&
      /no version matching/.test(error.message) &&
      error.message.includes('2.0.0')
  );
}

async function testFilePathsAndPreloaded() {
  const built = await fixture.buildBundle({ languages: ['json'], themes: ['base16.dark'] });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'semalume-ts-register-'));
  try {
    fixture.writeBundleToDirectory(dir, built);
    const register = {
      kind: 'semalume.register',
      schema_version: '1.0.0',
      default_source: 'local',
      sources: { local: { kind: 'bundle', manifest: './semalume.bundle.json' } },
      grammars: { js: { id: 'json' } },
      themes: { dark: { id: 'base16.dark' } },
    };
    const registerPath = path.join(dir, 'semalume.register.json');
    fs.writeFileSync(registerPath, JSON.stringify(register));
    const base = fixture.loadBaseTexts();
    const direct = new Runtime(base.grammarText, base.semanticsText);
    const themeText = fixture.readText('build/artifacts/themes/base16.dark.smlt.json');

    const byPath = await RegisterLoader.fromPath(registerPath);
    const handle = await byPath.loadGrammar('js');
    assert.equal(handle.tokenizeJson(INPUT), direct.tokenizeJson(INPUT));
    const theme = await byPath.loadTheme('dark');
    assert.equal(theme.parsed.kind, 'semalume.theme');

    const byUrl = await RegisterLoader.fromUrl(pathToFileURL(registerPath).href);
    const handle2 = await byUrl.loadGrammar('js');
    assert.equal(handle2.tokenizeJson(INPUT), direct.tokenizeJson(INPUT));

    const preloaded = await RegisterLoader.fromPreloaded(register, { baseUrl: dir });
    const handle3 = await preloaded.loadGrammar('js');
    assert.equal(handle3.tokenizeJson(INPUT), direct.tokenizeJson(INPUT));
    const theme3 = await preloaded.loadTheme('dark');
    assert.equal(theme3.text, themeText);

    // Preloaded register with a URL base resolves relative sources for fetch.
    const urlMap = {
      'https://reg.test/semalume.bundle.json': JSON.stringify(built.manifest),
    };
    for (const [relativePath, text] of Object.entries(built.files)) {
      urlMap['https://reg.test/' + relativePath] = text;
    }
    const memory = fixture.createMemoryFetch(urlMap);
    const urlPreloaded = await RegisterLoader.fromPreloaded(register, {
      baseUrl: 'https://reg.test/',
      fetch: memory.fetch,
    });
    const handle4 = await urlPreloaded.loadGrammar('js');
    assert.equal(handle4.tokenizeJson(INPUT), direct.tokenizeJson(INPUT));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function testMultiSourceCacheIsolation() {
  const builtA = await fixture.buildBundle({ languages: ['json'] });
  const builtB = await fixture.buildBundle({ languages: ['json', 'outer'], bundleVersion: '1.1.0' });
  const registerUrl = 'https://reg.test/semalume.register.json';
  const aBase = 'https://reg.test/a/';
  const bBase = 'https://reg.test/b/';
  const urlMap = {};
  urlMap[registerUrl] = JSON.stringify({
    kind: 'semalume.register',
    schema_version: '1.0.0',
    sources: {
      a: { kind: 'bundle', manifest: './a/semalume.bundle.json' },
      b: { kind: 'bundle', manifest: './b/semalume.bundle.json' },
    },
    default_source: 'a',
    grammars: {
      js: { id: 'json', source: 'a' },
      outer: { id: 'outer', source: 'b' },
    },
  });
  urlMap[aBase + 'semalume.bundle.json'] = JSON.stringify(builtA.manifest);
  for (const [relativePath, text] of Object.entries(builtA.files)) {
    urlMap[aBase + relativePath] = text;
  }
  urlMap[bBase + 'semalume.bundle.json'] = JSON.stringify(builtB.manifest);
  for (const [relativePath, text] of Object.entries(builtB.files)) {
    urlMap[bBase + relativePath] = text;
  }
  const memory = fixture.createMemoryFetch(urlMap);
  const storage = new MemoryStorage();

  const loader1 = await RegisterLoader.fromUrl(registerUrl, { fetch: memory.fetch, storage });
  const jsonA = await loader1.loadGrammar('js');
  const outerB = await loader1.loadGrammar('outer');
  assert.equal(jsonA.id, 'json');
  assert.equal(outerB.id, 'outer');

  const keysAfterBoth = await storage.keys();
  const activeKeys = keysAfterBoth.filter((key) => key.startsWith('semalume:active-bundle:'));
  assert.equal(activeKeys.length, 2, 'each source has its own active-bundle pointer');
  const fileKeys = keysAfterBoth.filter((key) => key.includes(':file:'));
  assert.ok(
    fileKeys.some((key) => key.includes('1.0.0:') || key.includes(`:${jsonA.entry.checksum.replace(/^sha256:/, '')}`)),
    'source A cache entries exist'
  );
  assert.ok(
    fileKeys.some((key) => key.includes(builtB.manifest.checksum.replace(/^sha256:/, ''))),
    'source B cache entries exist'
  );

  // A fresh loader on the same storage reuses each source's cache: using source
  // B does not invalidate source A's artifacts.
  const beforeReload = memory.calls.length;
  const loader2 = await RegisterLoader.fromUrl(registerUrl, { fetch: memory.fetch, storage });
  const jsonAgain = await loader2.loadGrammar('js');
  const reloadCalls = memory.calls.slice(beforeReload);
  assert.ok(reloadCalls.includes(registerUrl));
  assert.ok(reloadCalls.includes(aBase + 'semalume.bundle.json'));
  assert.ok(
    !reloadCalls.some((url) => url.startsWith(aBase + 'languages/')),
    'source A artifacts come from cache after source B was used'
  );
  assert.equal(jsonAgain.tokenizeJson(INPUT), jsonA.tokenizeJson(INPUT));

  const beforeB = memory.calls.length;
  const outerAgain = await loader2.loadGrammar('outer');
  const reloadBCalls = memory.calls.slice(beforeB);
  assert.ok(reloadBCalls.includes(bBase + 'semalume.bundle.json'));
  assert.ok(!reloadBCalls.some((url) => url.startsWith(bBase + 'languages/')));
  assert.equal(outerAgain.id, 'outer');
}

async function testDirectBundleLoaderThemesAndFormatting() {
  const built = await fixture.buildBundle({
    languages: ['json'],
    themes: ['base16.dark'],
    formatting: ['json'],
  });
  const loader = await BundleLoader.fromPreloaded(built);
  const theme = await loader.loadTheme('base16.dark');
  assert.equal(theme.id, 'base16.dark');
  assert.equal(theme.parsed.kind, 'semalume.theme');
  assert.equal(theme.text, fixture.readText('build/artifacts/themes/base16.dark.smlt.json'));
  const formatting = await loader.loadFormatting('JSON');
  assert.equal(formatting.id, 'json');
  assert.equal(formatting.parsed.kind, 'semalume.formatting');
  await assert.rejects(
    () => loader.loadTheme('missing-theme'),
    (error) => error instanceof MissingArtifactError && /no theme entry/.test(error.message)
  );
  await assert.rejects(
    () => loader.loadFormatting('missing-formatting'),
    (error) => error instanceof MissingArtifactError && /no formatting entry/.test(error.message)
  );
}

async function testFetchResponseObjects() {
  const built = await fixture.buildBundle({
    languages: ['json'],
    themes: ['base16.dark'],
    formatting: ['json'],
  });
  const register = {
    kind: 'semalume.register',
    schema_version: '1.0.0',
    default_source: 'local',
    sources: { local: { kind: 'bundle', manifest: './bundle/semalume.bundle.json' } },
  };
  const registerUrl = 'https://resp.test/semalume.register.json';
  const bundleBase = 'https://resp.test/bundle/';
  const urlMap = {};
  urlMap[registerUrl] = JSON.stringify(register);
  urlMap[bundleBase + 'semalume.bundle.json'] = JSON.stringify(built.manifest);
  for (const [relativePath, text] of Object.entries(built.files)) {
    urlMap[bundleBase + relativePath] = text;
  }
  const memory = fixture.createMemoryFetch(urlMap);
  // Node 22+ Fetch Response objects expose bytes() alongside arrayBuffer();
  // serve response-like objects with both methods to cover that shape.
  const responseFetch = async (url) => {
    const result = await memory.fetch(url);
    if (!result.ok) return { ok: false, status: result.status };
    return {
      ok: true,
      status: 200,
      url,
      async arrayBuffer() {
        return result.arrayBuffer();
      },
      async bytes() {
        return new Uint8Array(await result.arrayBuffer());
      },
      async text() {
        return result.text();
      },
    };
  };
  const loader = await RegisterLoader.fromUrl(registerUrl, { fetch: responseFetch });
  const base = fixture.loadBaseTexts();
  const direct = new Runtime(base.grammarText, base.semanticsText);
  const handle = await loader.loadGrammar('json');
  assert.equal(handle.tokenizeJson(INPUT), direct.tokenizeJson(INPUT));
  const formatting = await loader.loadFormatting('json');
  assert.equal(formatting.parsed.kind, 'semalume.formatting');
  const theme = await loader.loadTheme('base16.dark');
  assert.equal(theme.parsed.kind, 'semalume.theme');
}

async function main() {
  await testRegisterValidation();
  await testRegisterLazyBundleDownload();
  await testRegistrySource();
  await testRegistryValidation();
  await testRegistryMirrors();
  await testVersionConstraints();
  await testFilePathsAndPreloaded();
  await testMultiSourceCacheIsolation();
  await testDirectBundleLoaderThemesAndFormatting();
  await testFetchResponseObjects();
  console.log('ts register ok');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
