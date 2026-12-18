'use strict';

// Shared test fixture builder: turns the repository's build/artifacts data
// into an in-memory (and optionally on-disk) semalume.bundle fixture.

const fs = require('fs');
const path = require('path');
const { canonicalJson, sha256Hex, utf8Bytes } = require('../canonical.js');

const root = path.resolve(__dirname, '../..');
const readText = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');

function serializeJson(value) {
  return JSON.stringify(value, null, 2) + '\n';
}

async function shaPrefixed(text) {
  return 'sha256:' + (await sha256Hex(utf8Bytes(text)));
}

function loadBaseTexts() {
  return {
    packageText: readText('build/artifacts/languages/json/json.package.json'),
    grammarText: readText('build/artifacts/languages/json/json.parg.json'),
    semanticsText: readText('build/artifacts/languages/json/json.smls.json'),
    vocabularyText: readText('build/artifacts/vocabulary.json'),
  };
}

async function recomputeSemanticsChecksum(semantics) {
  const without = { ...semantics };
  delete without.checksum;
  const checksum = 'sha256:' + (await sha256Hex(canonicalJson(without)));
  semantics.checksum = checksum;
  return checksum;
}

async function buildLanguageTexts(id, base, options) {
  if (id === 'json') {
    let packageText = base.packageText;
    let grammarText = base.grammarText;
    let semanticsText = base.semanticsText;
    if (options.semanticsVocabularyVersion !== undefined) {
      const semantics = JSON.parse(semanticsText);
      semantics.vocabulary_version = options.semanticsVocabularyVersion;
      const checksum = await recomputeSemanticsChecksum(semantics);
      semanticsText = serializeJson(semantics);
      const pkg = JSON.parse(packageText);
      pkg.artifacts.semantics.checksum = checksum;
      packageText = serializeJson(pkg);
    }
    if (options.packageAliases !== undefined) {
      const pkg = JSON.parse(packageText);
      pkg.aliases = options.packageAliases.slice();
      packageText = serializeJson(pkg);
    }
    return { packageText, grammarText, semanticsText };
  }
  if (id === 'outer') {
    const pkg = JSON.parse(base.packageText);
    pkg.id = 'outer';
    pkg.title = 'Outer';
    pkg.aliases = ['outeralias', 'ot'];
    const semantics = JSON.parse(base.semanticsText);
    semantics.language = 'outer';
    semantics.embedded = [
      { selector: 'never_matches', selector_kind: 'rule', language: 'json', entry: 'main' },
    ];
    if (options.semanticsVocabularyVersion !== undefined) {
      semantics.vocabulary_version = options.semanticsVocabularyVersion;
    }
    const checksum = await recomputeSemanticsChecksum(semantics);
    pkg.artifacts.semantics = { ...pkg.artifacts.semantics, checksum, path: 'outer.smls.json' };
    pkg.artifacts.grammar = { ...pkg.artifacts.grammar, path: 'outer.parg.json' };
    return {
      packageText: serializeJson(pkg),
      grammarText: base.grammarText,
      semanticsText: serializeJson(semantics),
    };
  }
  throw new Error(`unknown fixture language: ${id}`);
}

async function computeManifestChecksum(manifest) {
  const without = { ...manifest };
  delete without.checksum;
  return 'sha256:' + (await sha256Hex(canonicalJson(without)));
}

async function signManifest(manifest) {
  manifest.checksum = await computeManifestChecksum(manifest);
  return manifest;
}

async function buildBundle(options = {}) {
  const base = options.base || loadBaseTexts();
  const languages = options.languages || ['json'];
  const bundleVersion = options.bundleVersion || '1.0.0';
  const vocabularyVersion = options.vocabularyVersion || '1.0.0';
  const runtimeCompat = options.runtimeCompat || { min: '0.1.0', max: '1.0.0' };
  const vocabularyPath = options.vocabularyPath || 'vocabulary.json';
  const vocabularyText = options.vocabularyText !== undefined ? options.vocabularyText : base.vocabularyText;
  const urlsBase = options.urlsBase || 'https://objects.test';
  const files = {};
  const entries = [];
  const artifactTexts = {};

  for (const id of languages) {
    const texts = await buildLanguageTexts(id, base, options);
    artifactTexts[id] = texts;
    const pkg = JSON.parse(texts.packageText);
    const filePaths = {
      package: `languages/${id}/${id}.package.json`,
      grammar: `languages/${id}/${id}.parg.json`,
      semantics: `languages/${id}/${id}.smls.json`,
    };
    const fileSha = {};
    const urls = {};
    for (const role of ['package', 'grammar', 'semantics']) {
      const text = texts[`${role}Text`];
      const hex = await sha256Hex(utf8Bytes(text));
      fileSha[role] = 'sha256:' + hex;
      urls[role] = `${urlsBase}/objects/sha256/${hex}/${path.posix.basename(filePaths[role])}`;
      files[filePaths[role]] = text;
    }
    const embedded = id === 'outer' ? ['json'] : [];
    const schemaVersion =
      options.schemaVersions && options.schemaVersions[id]
        ? options.schemaVersions[id]
        : '1.0.0';
    const ref = {
      kind: 'language',
      id,
      version: options.languageVersions && options.languageVersions[id] ? options.languageVersions[id] : '1.0.0',
      schema_version: schemaVersion,
      checksum: pkg.artifacts.semantics.checksum,
      grammar_checksum: pkg.artifacts.grammar.checksum,
      source_hash: pkg.artifacts.grammar.source_hash,
      embedded,
      files: filePaths,
      file_sha256: fileSha,
      provenance: pkg.provenance,
      license: pkg.license,
    };
    if (options.includeUrls) ref.urls = urls;
    entries.push(ref);
  }
  entries.sort((left, right) => {
    if (left.kind !== right.kind) return left.kind < right.kind ? -1 : 1;
    if (left.id !== right.id) return left.id < right.id ? -1 : 1;
    return 0;
  });
  const manifest = {
    kind: 'semalume.bundle',
    schema_version: options.manifestSchemaVersion || '1.0.0',
    bundle_version: bundleVersion,
    vocabulary_version: vocabularyVersion,
    runtime_compat: runtimeCompat,
    vocabulary: {
      path: vocabularyPath,
      sha256: await shaPrefixed(vocabularyText),
    },
    entries,
  };
  await signManifest(manifest);
  if (options.includeVocabularyFile !== false) {
    files[vocabularyPath] = vocabularyText;
  }
  return { manifest, files, artifactTexts };
}

function writeBundleToDirectory(directory, fixture) {
  const manifestPath = path.join(directory, 'semalume.bundle.json');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(manifestPath, serializeJson(fixture.manifest));
  for (const [relativePath, text] of Object.entries(fixture.files)) {
    const target = path.join(directory, relativePath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  }
  return manifestPath;
}

// A fetch implementation backed by an in-memory URL -> text map, recording
// every requested URL. Used to test caching/invalidation with no network.
function createMemoryFetch(urls, options = {}) {
  const calls = [];
  function setUrl(url, value) {
    urls[url] = value;
  }
  const fetchFn = async (url) => {
    calls.push(url);
    if (options.beforeFetch) await options.beforeFetch(url, calls.length);
    if (!Object.prototype.hasOwnProperty.call(urls, url)) {
      return { ok: false, status: 404 };
    }
    const value = urls[url];
    const text = typeof value === 'string' ? value : Buffer.from(value).toString('utf8');
    return {
      ok: true,
      status: 200,
      url,
      async arrayBuffer() {
        return utf8Bytes(text).buffer;
      },
      async text() {
        return text;
      },
    };
  };
  return { fetch: fetchFn, calls, setUrl };
}

module.exports = {
  root,
  readText,
  serializeJson,
  shaPrefixed,
  loadBaseTexts,
  computeManifestChecksum,
  signManifest,
  buildBundle,
  writeBundleToDirectory,
  createMemoryFetch,
};
