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
  let result;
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
    result = { packageText, grammarText, semanticsText };
  } else if (id === 'outer') {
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
    result = {
      packageText: serializeJson(pkg),
      grammarText: base.grammarText,
      semanticsText: serializeJson(semantics),
    };
  } else {
    throw new Error(`unknown fixture language: ${id}`);
  }
  const targetVersion = options.languageVersions && options.languageVersions[id];
  if (targetVersion !== undefined) {
    const pkg = JSON.parse(result.packageText);
    pkg.version = targetVersion;
    result.packageText = serializeJson(pkg);
  }
  return result;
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
  for (const id of options.themes || []) {
    const themeText = readText(`build/artifacts/themes/${id}.smlt.json`);
    const artifact = JSON.parse(themeText);
    const relativePath = `themes/${id}.smlt.json`;
    const hex = await sha256Hex(utf8Bytes(themeText));
    files[relativePath] = themeText;
    const entry = {
      kind: 'theme',
      id,
      version: artifact.version || '1.0.0',
      schema_version: artifact.schema_version || '1.0.0',
      checksum: artifact.checksum,
      files: { theme: relativePath },
      file_sha256: { theme: 'sha256:' + hex },
    };
    if (options.includeUrls) {
      entry.urls = { theme: `${urlsBase}/objects/sha256/${hex}/${path.posix.basename(relativePath)}` };
    }
    entries.push(entry);
  }
  for (const id of options.formatting || []) {
    const formattingText = readText(`build/artifacts/formatting/${id}.smlf.json`);
    const artifact = JSON.parse(formattingText);
    const relativePath = `formatting/${id}.smlf.json`;
    const hex = await sha256Hex(utf8Bytes(formattingText));
    files[relativePath] = formattingText;
    const without = { ...artifact };
    delete without.checksum;
    const checksum = 'sha256:' + (await sha256Hex(canonicalJson(without)));
    const entry = {
      kind: 'formatting',
      id,
      version: artifact.version || '1.0.0',
      schema_version: artifact.schema_version || '1.0.0',
      checksum,
      files: { formatting: relativePath },
      file_sha256: { formatting: 'sha256:' + hex },
    };
    if (options.includeUrls) {
      entry.urls = {
        formatting: `${urlsBase}/objects/sha256/${hex}/${path.posix.basename(relativePath)}`,
      };
    }
    entries.push(entry);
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

// Builds a semalume.registry index over one or more bundle fixtures; extra
// bundles add additional versions of the same artifact ids.
async function buildRegistry(options = {}) {
  const urlsBase = options.urlsBase || 'https://cdn.test';
  const built = options.built || (await buildBundle({ ...options, includeUrls: true, urlsBase }));
  const extraBundles = options.extraBundles || [];
  const artifacts = [];
  const seen = new Set();
  for (const source of [built, ...extraBundles]) {
    for (const entry of source.manifest.entries) {
      const key = `${entry.kind}:${entry.id}:${entry.version}`;
      if (seen.has(key)) continue;
      seen.add(key);
      artifacts.push(JSON.parse(JSON.stringify(entry)));
    }
  }
  artifacts.sort((left, right) => {
    if (left.kind !== right.kind) return left.kind < right.kind ? -1 : 1;
    if (left.id !== right.id) return left.id < right.id ? -1 : 1;
    return compareVersionStrings(left.version, right.version);
  });
  const vocabularyText = built.files[built.manifest.vocabulary.path];
  const vocabularySha = await shaPrefixed(vocabularyText);
  const vocabularyHex = vocabularySha.replace(/^sha256:/, '');
  const bundles =
    options.bundles !== undefined
      ? options.bundles
      : [
          {
            bundle_version: built.manifest.bundle_version,
            vocabulary_version: built.manifest.vocabulary_version,
            runtime_compat: built.manifest.runtime_compat,
            checksum: built.manifest.checksum,
            manifest_url: `${urlsBase}/bundles/${built.manifest.bundle_version}/semalume.bundle.json`,
            tarball_url: `${urlsBase}/bundles/${built.manifest.bundle_version}.tar.gz`,
            tarball_sha256: 'sha256:' + '0'.repeat(64),
          },
        ];
  const registry = {
    kind: 'semalume.registry',
    schema_version: '1.0.0',
    registry_version: options.registryVersion || '1.0.0',
    vocabulary_version: built.manifest.vocabulary_version,
    bundles,
    artifacts,
    vocabulary: {
      version: built.manifest.vocabulary_version,
      url: `${urlsBase}/objects/sha256/${vocabularyHex}/vocabulary.json`,
      sha256: vocabularySha,
    },
    licenses: {},
    provenance: [],
  };
  if (options.mirrors !== undefined) registry.mirrors = options.mirrors;
  return { registry, built, files: built.files, extraBundles };
}

function compareVersionStrings(left, right) {
  const leftParts = String(left).split('.').map(Number);
  const rightParts = String(right).split('.').map(Number);
  for (let index = 0; index < 3; index += 1) {
    if (leftParts[index] !== rightParts[index]) return leftParts[index] < rightParts[index] ? -1 : 1;
  }
  return 0;
}

// URL -> text map for every artifact URL in a registry fixture (including
// vocabulary), ready for createMemoryFetch.
function registryFetchMap(info) {
  const urls = {};
  for (const source of [info.built, ...(info.extraBundles || [])]) {
    for (const entry of source.manifest.entries) {
      for (const [role, url] of Object.entries(entry.urls || {})) {
        const relativePath = entry.files && entry.files[role];
        if (relativePath && source.files[relativePath] !== undefined) {
          urls[url] = source.files[relativePath];
        }
      }
    }
  }
  urls[info.registry.vocabulary.url] = info.files[info.built.manifest.vocabulary.path];
  return urls;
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
  buildRegistry,
  registryFetchMap,
  writeBundleToDirectory,
  createMemoryFetch,
};
