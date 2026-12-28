'use strict';

// Bundle-aware loader for semalume.bundle manifests (contract v1): resolves a
// language by id/alias (including its embedded closure), fetches/reads the
// package/grammar/semantics artifacts, verifies exact-byte digests and
// artifact checksums, applies the runtime/vocabulary/schema compatibility
// rules, and constructs a Runtime. Works in the browser (fetch + Web Crypto,
// IndexedDB/Cache Storage/localStorage) and in Node (file: URLs, node:crypto,
// preloaded maps, injectable storage). The shared ArtifactLoader base also
// serves RegistryLoader (registry.js) and covers theme/formatting verification
// and version selection.

const {
  canonicalJson,
  bytesToText,
  utf8Bytes,
  toBytes,
  sha256Hex,
  isSha256,
  isNodeRuntime,
} = require('./canonical.js');
const { VersionedCache, MemoryStorage } = require('./cache.js');
const { RUNTIME_VERSION } = require('./version.js');

const SUPPORTED_SCHEMA_MAJORS = [1];

class SemalumeError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = this.constructor.name;
    if (options.code) this.code = options.code;
    if (options.details !== undefined) this.details = options.details;
    if (options.cause !== undefined) this.cause = options.cause;
  }
}

class MissingArtifactError extends SemalumeError {
  constructor(message, options = {}) {
    super(message, { code: 'missing_artifact', ...options });
  }
}

class ChecksumError extends SemalumeError {
  constructor(message, options = {}) {
    super(message, { code: 'checksum_mismatch', ...options });
  }
}

class CompatibilityError extends SemalumeError {
  constructor(message, options = {}) {
    super(message, { code: 'incompatible', ...options });
  }
}

class ValidationError extends SemalumeError {
  constructor(message, options = {}) {
    super(message, { code: 'invalid', ...options });
  }
}

class SchemaError extends SemalumeError {
  constructor(message, options = {}) {
    super(message, { code: 'invalid_schema', ...options });
  }
}

class NotFoundError extends SemalumeError {
  constructor(message, options = {}) {
    super(message, { code: 'not_found', ...options });
  }
}

class GrammarError extends SemalumeError {
  constructor(message, options = {}) {
    super(message, { code: 'grammar_pairing', ...options });
  }
}

class InputError extends SemalumeError {
  constructor(message, options = {}) {
    super(message, { code: 'invalid_input', ...options });
  }
}

class IoError extends SemalumeError {
  constructor(message, options = {}) {
    super(message, { code: 'io', ...options });
  }
}

function parseVersionString(version, label = 'version') {
  const match = /^([0-9]+)\.([0-9]+)\.([0-9]+)$/.exec(String(version === undefined || version === null ? '' : version).trim());
  if (!match) {
    throw new ValidationError(`invalid ${label}: ${JSON.stringify(version)} (expected MAJOR.MINOR.PATCH)`);
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    raw: String(version).trim(),
  };
}

function compareParsedVersions(left, right) {
  if (left.major !== right.major) return left.major < right.major ? -1 : 1;
  if (left.minor !== right.minor) return left.minor < right.minor ? -1 : 1;
  if (left.patch !== right.patch) return left.patch < right.patch ? -1 : 1;
  return 0;
}

function compareVersions(left, right) {
  return compareParsedVersions(parseVersionString(left), parseVersionString(right));
}

// Version constraints follow the collection contract: "*" or a comma-separated
// conjunction of comparators >=, <=, >, <, =, != over 3-part versions, plus
// the shorthands ^x.y.z (>=x.y.z <(x+1).0.0) and ~x.y.z (>=x.y.z <x.(y+1).0).
function parseVersionConstraint(constraint, label = 'version constraint') {
  const text = String(constraint === undefined || constraint === null ? '' : constraint).trim();
  if (text === '' || text === '*') {
    return { raw: text || '*', matches: () => true };
  }
  const clauses = text.split(',').map((clause) => clause.trim());
  if (clauses.some((clause) => clause.length === 0)) {
    throw new ValidationError(`invalid ${label}: ${JSON.stringify(constraint)}`);
  }
  const tests = clauses.map((clause) => {
    const match = /^(>=|<=|!=|>|<|=|\^|~)?\s*(\d+\.\d+\.\d+)$/.exec(clause);
    if (!match) {
      throw new ValidationError(`invalid ${label}: ${JSON.stringify(constraint)}`);
    }
    const version = parseVersionString(match[2], label);
    const operator = match[1] || '=';
    if (operator === '^') {
      const upper = { major: version.major + 1, minor: 0, patch: 0 };
      return (candidate) =>
        compareParsedVersions(candidate, version) >= 0 && compareParsedVersions(candidate, upper) < 0;
    }
    if (operator === '~') {
      const upper = { major: version.major, minor: version.minor + 1, patch: 0 };
      return (candidate) =>
        compareParsedVersions(candidate, version) >= 0 && compareParsedVersions(candidate, upper) < 0;
    }
    if (operator === '>=') return (candidate) => compareParsedVersions(candidate, version) >= 0;
    if (operator === '<=') return (candidate) => compareParsedVersions(candidate, version) <= 0;
    if (operator === '>') return (candidate) => compareParsedVersions(candidate, version) > 0;
    if (operator === '<') return (candidate) => compareParsedVersions(candidate, version) < 0;
    if (operator === '!=') return (candidate) => compareParsedVersions(candidate, version) !== 0;
    return (candidate) => compareParsedVersions(candidate, version) === 0;
  });
  return { raw: text, matches: (candidate) => tests.every((test) => test(candidate)) };
}

function checkSchemaVersion(label, schemaVersion, supportedMajors = SUPPORTED_SCHEMA_MAJORS) {
  if (schemaVersion === undefined || schemaVersion === null) {
    throw new ValidationError(`${label} is missing schema_version`);
  }
  const parsed = parseVersionString(schemaVersion, `${label} schema_version`);
  if (!supportedMajors.includes(parsed.major)) {
    throw new CompatibilityError(
      `${label} declares schema_version ${schemaVersion}; supported major versions: ${supportedMajors.join(', ')}`,
      { details: { schema_version: schemaVersion, supported_major_versions: supportedMajors } }
    );
  }
}

function formatCompatRange(compat) {
  const min = compat.min;
  const max = compat.max;
  return max ? `>= ${min}, < ${max}` : `>= ${min}`;
}

function checkRuntimeCompat(manifest, runtimeVersion) {
  const compat = manifest.runtime_compat;
  if (!compat || typeof compat !== 'object' || Array.isArray(compat)) {
    throw new ValidationError(`bundle ${manifest.bundle_version} is missing runtime_compat`);
  }
  if (compat.min === undefined || compat.min === null) {
    throw new ValidationError(`bundle ${manifest.bundle_version} runtime_compat is missing min`);
  }
  const min = parseVersionString(compat.min, 'runtime_compat.min');
  const max = compat.max !== undefined && compat.max !== null
    ? parseVersionString(compat.max, 'runtime_compat.max')
    : null;
  const runtime = parseVersionString(runtimeVersion, 'runtime version');
  const below = compareParsedVersions(runtime, min) < 0;
  const above = max !== null && compareParsedVersions(runtime, max) >= 0;
  if (below || above) {
    throw new CompatibilityError(
      `bundle ${manifest.bundle_version} requires runtime ${formatCompatRange(compat)}; this runtime is ${runtimeVersion}`,
      {
        details: {
          bundle_version: manifest.bundle_version,
          runtime_compat: { min: compat.min, max: compat.max },
          runtime_version: runtimeVersion,
        },
      }
    );
  }
}

function directoryUrlFrom(url) {
  const text = String(url);
  try {
    return new URL('.', text).href;
  } catch (_error) {
    const index = text.lastIndexOf('/');
    return index >= 0 ? text.slice(0, index + 1) : null;
  }
}

function ensureDirectoryUrl(url) {
  if (!url) return url;
  const text = String(url);
  return text.endsWith('/') ? text : text + '/';
}

async function defaultFetch(url) {
  const textUrl = String(url);
  if (isNodeRuntime() && /^file:/i.test(textUrl)) {
    const { fileURLToPath } = require('node:url');
    const fs = require('node:fs');
    let filePath;
    try {
      filePath = fileURLToPath(textUrl);
    } catch (_error) {
      return { ok: false, status: 400 };
    }
    try {
      const data = fs.readFileSync(filePath);
      return { ok: true, status: 200, bytes: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) };
    } catch (error) {
      if (error && (error.code === 'ENOENT' || error.code === 'EISDIR')) {
        return { ok: false, status: 404 };
      }
      throw error;
    }
  }
  if (typeof globalThis.fetch === 'function') return globalThis.fetch(textUrl);
  throw new Error('no fetch implementation is available');
}

async function readFetchedBytes(result) {
  if (result === null || result === undefined) return { ok: false, status: 0 };
  if (
    typeof result === 'string' ||
    result instanceof Uint8Array ||
    result instanceof ArrayBuffer ||
    (typeof Buffer !== 'undefined' && Buffer.isBuffer(result))
  ) {
    return { ok: true, status: 200, bytes: toBytes(result) };
  }
  if (typeof result === 'object') {
    if (result.ok === false) return { ok: false, status: result.status || 404 };
    let bytes = null;
    if (result.bytes !== undefined && typeof result.bytes !== 'function') {
      bytes = toBytes(result.bytes);
    } else if (typeof result.arrayBuffer === 'function') {
      bytes = new Uint8Array(await result.arrayBuffer());
    } else if (typeof result.bytes === 'function') {
      const value = await result.bytes();
      bytes = value instanceof ArrayBuffer ? new Uint8Array(value) : toBytes(value);
    } else if (typeof result.text === 'function') {
      bytes = utf8Bytes(await result.text());
    }
    if (bytes !== null) return { ok: true, status: result.status || 200, bytes };
  }
  return { ok: false, status: 0 };
}

function contentAddressDigest(url) {
  const match = /\/objects\/sha256\/([0-9a-f]{64})\//.exec(String(url));
  return match ? match[1] : null;
}

function parseJsonText(text, label) {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new ValidationError(`${label} is not valid JSON: ${error && error.message ? error.message : error}`, { cause: error });
  }
}

function sortRefs(entries) {
  return [...entries].sort((left, right) => {
    if (left.kind !== right.kind) return left.kind < right.kind ? -1 : 1;
    if (left.id !== right.id) return left.id < right.id ? -1 : 1;
    if (left.version !== right.version) return compareVersions(left.version, right.version);
    return 0;
  });
}

// Shared artifact-set loader: resolves artifacts by kind/id/version (including
// embedded language closures), fetches/reads the files, verifies exact-byte
// digests and canonical artifact checksums, applies runtime/vocabulary/schema
// compatibility rules, and constructs Runtimes and verified theme/formatting
// handles. Subclasses supply the artifact set (BundleLoader: a semalume.bundle
// manifest; RegistryLoader: a semalume.registry index).

class ArtifactLoader {
  constructor(options = {}) {
    this.manifest = options.manifest;
    this.manifestRaw = options.manifestRaw || null;
    this.manifestUrl = options.manifestUrl || null;
    this.baseUrl = options.baseUrl ? ensureDirectoryUrl(options.baseUrl) : null;
    this.files = options.files !== undefined ? options.files : null;
    this.runtimeVersion = options.runtimeVersion || RUNTIME_VERSION;
    this.supportedSchemaMajors = options.supportedSchemaMajors || SUPPORTED_SCHEMA_MAJORS;
    this.aliases = options.aliases || null;
    this.fetchImpl = options.fetch || null;
    if (options.offline !== undefined) {
      this.offline = !!options.offline;
    } else {
      this.offline = false;
    }
    this.cacheScope = options.cacheScope || null;
    this.sourceKind = options.sourceKind || 'bundle';
    this._storageOption = options.storage || null;
    this._cache = null;
    this._entries = new Map();
    this._languageEntries = new Map();
    this._refsByKindId = new Map();
    this._roles = new Map();
    this._rolePromises = new Map();
    this._languages = new Map();
    this._themes = new Map();
    this._formatting = new Map();
    this._vocabulary = null;
    this._vocabularyPromise = null;
    this._verified = false;
  }

  get sourceLabel() {
    return `${this.sourceKind} ${this.manifest.bundle_version}`;
  }

  get bundleVersion() {
    return this.manifest ? this.manifest.bundle_version : undefined;
  }

  get checksum() {
    return this.manifest ? this.manifest.checksum : undefined;
  }

  get storage() {
    return this._storageOption;
  }

  _getCache() {
    if (!this._cache) {
      const storage = this._storageOption || new MemoryStorage();
      this._cache = new VersionedCache(
        storage,
        {
          bundle_version: this.manifest.bundle_version,
          checksum: this.manifest.checksum,
        },
        { scope: this.cacheScope }
      );
    }
    return this._cache;
  }

  _activeFetcher() {
    if (this.offline) return null;
    return this.fetchImpl || defaultFetch;
  }

  async _lookupPreloaded(relativePath) {
    if (!relativePath || this.files === null || this.files === undefined) return null;
    if (typeof this.files === 'function') {
      const value = await this.files(relativePath);
      return value === null || value === undefined ? null : value;
    }
    if (this.files instanceof Map) {
      return this.files.has(relativePath) ? this.files.get(relativePath) : null;
    }
    if (typeof this.files === 'object' && Object.prototype.hasOwnProperty.call(this.files, relativePath)) {
      const value = this.files[relativePath];
      return value === null || value === undefined ? null : value;
    }
    return null;
  }

  _resolveUrl(relativePath) {
    if (typeof relativePath !== 'string' || relativePath.length === 0) return null;
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(relativePath)) return relativePath;
    if (!this.baseUrl) return null;
    try {
      return new URL(relativePath, this.baseUrl).href;
    } catch (_error) {
      return null;
    }
  }


  _missingLanguageError(token) {
    return new MissingArtifactError(
      `missing artifact ${token}: no language entry in ${this.sourceLabel}; run \`semalume data install ${token}\``,
      { details: { token, bundle_version: this.manifest.bundle_version } }
    );
  }

  _missingKindError(kind, token) {
    return new MissingArtifactError(
      `missing artifact ${token}: no ${kind} entry in ${this.sourceLabel}`,
      { details: { token, kind, bundle_version: this.manifest.bundle_version } }
    );
  }

  _indexRef(ref) {
    const pair = ref.kind + ':' + ref.id;
    const list = this._refsByKindId.get(pair);
    if (list) {
      list.push(ref);
    } else {
      this._refsByKindId.set(pair, [ref]);
    }
  }

  _finalizeEntryIndex() {
    this._entries = new Map();
    this._languageEntries = new Map();
    for (const [pair, list] of this._refsByKindId) {
      list.sort((left, right) => compareVersions(left.version, right.version));
      const selected = list[list.length - 1];
      this._entries.set(pair, selected);
      if (selected.kind === 'language') this._languageEntries.set(selected.id, selected);
    }
  }

  _selectRef(kind, id, version) {
    const list = this._refsByKindId.get(kind + ':' + id);
    if (!list || list.length === 0) return null;
    if (version === undefined || version === null || version === '') return list[list.length - 1];
    const constraint = parseVersionConstraint(version, `${kind} ${id} version`);
    let selected = null;
    for (const ref of list) {
      if (constraint.matches(parseVersionString(ref.version, `${kind} ${id} version`))) selected = ref;
    }
    return selected;
  }

  _versionMismatchError(kind, id, version, list) {
    const available = (list || []).map((ref) => ref.version).join(', ');
    return new MissingArtifactError(
      `${kind} ${id} has no version matching ${JSON.stringify(version)} in ${this.sourceLabel}` +
        (available ? ` (available: ${available})` : ''),
      { details: { kind, id, version, available: (list || []).map((ref) => ref.version) } }
    );
  }

  async resolveId(kind, token) {
    if (kind === 'language') return this.resolveLanguageId(token);
    if (typeof token !== 'string' || token.length === 0) {
      throw this._missingKindError(kind, String(token));
    }
    const refs = Array.from(this._entries.values()).filter((ref) => ref.kind === kind);
    const exact = refs.find((ref) => ref.id === token);
    if (exact) return exact.id;
    const lower = token.toLowerCase();
    const caseInsensitive = refs.find((ref) => ref.id.toLowerCase() === lower);
    if (caseInsensitive) return caseInsensitive.id;
    throw this._missingKindError(kind, token);
  }

  async resolveLanguageId(token) {
    if (typeof token !== 'string' || token.length === 0) {
      throw this._missingLanguageError(String(token));
    }
    const entries = Array.from(this._languageEntries.values());
    const exact = entries.find((ref) => ref.id === token);
    if (exact) return exact.id;
    const lower = token.toLowerCase();
    const caseInsensitive = entries.find((ref) => ref.id.toLowerCase() === lower);
    if (caseInsensitive) return caseInsensitive.id;
    if (this.aliases && typeof this.aliases === 'object') {
      for (const [alias, target] of Object.entries(this.aliases)) {
        if (alias === token || alias.toLowerCase() === lower) {
          const targetEntry = entries.find(
            (ref) => ref.id === target || ref.id.toLowerCase() === String(target).toLowerCase()
          );
          if (targetEntry) return targetEntry.id;
        }
      }
    }
    for (const ref of entries) {
      let pkg;
      try {
        pkg = (await this._loadRole(ref, 'package')).parsed;
      } catch (error) {
        if (error instanceof MissingArtifactError) continue;
        throw error;
      }
      const aliases = pkg && Array.isArray(pkg.aliases) ? pkg.aliases : [];
      if (aliases.some((alias) => String(alias) === token || String(alias).toLowerCase() === lower)) {
        return ref.id;
      }
    }
    throw this._missingLanguageError(token);
  }

  async resolveLanguage(token) {
    return this.resolveLanguageId(token);
  }

  async _fetchUrl(url) {
    const fetcher = this._activeFetcher();
    if (!fetcher) return { ok: false, reason: 'network access is disabled' };
    try {
      const result = await fetcher(url);
      const normalized = await readFetchedBytes(result);
      if (!normalized.ok) {
        return {
          ok: false,
          status: normalized.status || 0,
          reason: normalized.status ? `HTTP ${normalized.status}` : 'unavailable',
        };
      }
      return { ok: true, bytes: normalized.bytes, text: bytesToText(normalized.bytes) };
    } catch (error) {
      return {
        ok: false,
        reason: error && error.message ? error.message : String(error),
        error,
      };
    }
  }

  // Obtains and verifies one file. spec:
  //   { context, missingMessage, cacheSubkey, relativePath, urls, expectedSha,
  //     verify({bytes, text, digest, source}) -> Promise<verifiedObject> }
  async _obtainFile(spec) {
    const cache = this._getCache();
    const preloaded = await this._lookupPreloaded(spec.relativePath);
    if (preloaded !== null && preloaded !== undefined) {
      const bytes = toBytes(preloaded);
      const text = bytesToText(bytes);
      const digest = 'sha256:' + (await sha256Hex(bytes));
      if (spec.expectedSha && digest !== spec.expectedSha) {
        throw new ChecksumError(
          `checksum mismatch for ${spec.context}: exact-byte digest mismatch (expected ${spec.expectedSha}, computed ${digest})`,
          { details: { context: spec.context, expected: spec.expectedSha, computed: digest, source: 'preloaded' } }
        );
      }
      const verified = (await spec.verify({ bytes, text, digest, source: 'preloaded' })) || {};
      return { ...verified, text, bytes, digest, source: 'preloaded' };
    }

    let cachedError = null;
    if (spec.cacheSubkey) {
      const cached = await cache.get(spec.cacheSubkey);
      if (cached !== null) {
        const bytes = utf8Bytes(cached);
        const digest = 'sha256:' + (await sha256Hex(bytes));
        try {
          if (spec.expectedSha && digest !== spec.expectedSha) {
            throw new ChecksumError(
              `checksum mismatch for ${spec.context}: exact-byte digest mismatch (expected ${spec.expectedSha}, computed ${digest})`,
              { details: { context: spec.context, expected: spec.expectedSha, computed: digest, source: 'cache' } }
            );
          }
          const verified = (await spec.verify({ bytes, text: cached, digest, source: 'cache' })) || {};
          return { ...verified, text: cached, bytes, digest, source: 'cache' };
        } catch (error) {
          if (error instanceof ChecksumError || error instanceof CompatibilityError) {
            cachedError = error;
            await cache.delete(spec.cacheSubkey);
          } else {
            throw error;
          }
        }
      }
    }

    const urls = Array.from(new Set((spec.urls || []).filter(Boolean)));
    let lastReason = null;
    let fetchedAny = false;
    if (this._activeFetcher()) {
      for (const url of urls) {
        const fetched = await this._fetchUrl(url);
        if (!fetched.ok) {
          lastReason = fetched.reason || lastReason;
          continue;
        }
        fetchedAny = true;
        const { bytes, text } = fetched;
        const digestHex = await sha256Hex(bytes);
        const digest = 'sha256:' + digestHex;
        const addressDigest = contentAddressDigest(url);
        if (addressDigest && addressDigest !== digestHex) {
          throw new ChecksumError(
            `checksum mismatch for ${spec.context}: content-addressed URL digest mismatch (url declares ${addressDigest}, bytes are ${digest})`,
            { details: { context: spec.context, url, expected: addressDigest, computed: digest } }
          );
        }
        if (spec.expectedSha && digest !== spec.expectedSha) {
          throw new ChecksumError(
            `checksum mismatch for ${spec.context}: exact-byte digest mismatch (expected ${spec.expectedSha}, computed ${digest})`,
            { details: { context: spec.context, expected: spec.expectedSha, computed: digest, source: 'fetch', url } }
          );
        }
        const verified = (await spec.verify({ bytes, text, digest, source: 'fetch', url })) || {};
        if (spec.cacheSubkey) await cache.set(spec.cacheSubkey, text);
        return { ...verified, text, bytes, digest, source: 'fetch', url };
      }
    }

    if (cachedError) throw cachedError;
    const suffix = lastReason && fetchedAny === false && urls.length > 0 ? ` (${lastReason})` : '';
    throw new MissingArtifactError(spec.missingMessage + suffix, {
      details: { context: spec.context, relativePath: spec.relativePath || null, urls },
    });
  }

  async _loadRoles(ref) {
    const key = `${ref.kind}:${ref.id}:${ref.version}`;
    if (this._roles.has(key)) return this._roles.get(key);
    const promise = (async () => {
      const hasCompiled = Boolean(
        (ref.files && ref.files.compiled) ||
        (ref.urls && ref.urls.compiled) ||
        (ref.file_sha256 && ref.file_sha256.compiled)
      );
      const [pkg, grammar, semantics, compiled] = await Promise.all([
        this._loadRole(ref, 'package'),
        this._loadRole(ref, 'grammar'),
        this._loadRole(ref, 'semantics'),
        hasCompiled ? this._loadRole(ref, 'compiled') : Promise.resolve(null),
      ]);
      const roles = {
        package: { parsed: pkg.parsed, text: pkg.text, source: pkg.source },
        grammar: { parsed: grammar.parsed, text: grammar.text, source: grammar.source },
        semantics: { parsed: semantics.parsed, text: semantics.text, source: semantics.source },
      };
      if (compiled) {
        roles.compiled = { parsed: compiled.parsed, text: compiled.text, source: compiled.source };
      }
      return roles;
    })();
    this._roles.set(key, promise);
    promise.catch(() => {
      if (this._roles.get(key) === promise) this._roles.delete(key);
    });
    return promise;
  }

  _entryFileUrls(ref, role, relativePath) {
    const urls = [];
    if (ref.urls && typeof ref.urls[role] === 'string') {
      const absolute = this._resolveUrl(ref.urls[role]);
      if (absolute) urls.push(absolute);
    }
    const resolved = this._resolveUrl(relativePath);
    if (resolved) urls.push(resolved);
    return urls;
  }

  _cacheSubkeyFor(ref, role, relativePath) {
    return relativePath ? `file:${relativePath}` : `file:${ref.kind}/${ref.id}/${role}`;
  }

  async _loadRole(ref, role) {
    const key = `${ref.kind}:${ref.id}:${ref.version}:${role}`;
    if (this._rolePromises.has(key)) return this._rolePromises.get(key);
    const relativePath = ref.files && ref.files[role] ? ref.files[role] : null;
    const expectedSha = ref.file_sha256 && ref.file_sha256[role] ? ref.file_sha256[role] : null;
    if (expectedSha && !isSha256(expectedSha)) {
      throw new ValidationError(
        `${this.sourceLabel} entry ${ref.id} ${ref.version} has an invalid file_sha256 for ${role}`
      );
    }
    const spec = {
      context: `${ref.id}@${ref.version} (${role})`,
      missingMessage: `missing artifact ${ref.id}@${ref.version} (${role}): run \`semalume data install ${ref.id}\` or \`semalume data fetch semalume.bundle.json\``,
      cacheSubkey: this._cacheSubkeyFor(ref, role, relativePath),
      relativePath,
      urls: this._entryFileUrls(ref, role, relativePath),
      expectedSha,
      verify: async (info) => ({ parsed: await this._verifyRole(ref, role, info.text) }),
    };
    const promise = this._obtainFile(spec);
    this._rolePromises.set(key, promise);
    try {
      return await promise;
    } catch (error) {
      this._rolePromises.delete(key);
      throw error;
    }
  }

  async _verifyRole(ref, role, text) {
    if (role === 'package') return this._verifyPackage(ref, text);
    if (role === 'grammar') return this._verifyGrammar(ref, text);
    if (role === 'semantics') return this._verifySemantics(ref, text);
    if (role === 'compiled') return this._verifyCompiledPlan(ref, text);
    if (role === 'theme') return this._verifyTheme(ref, text);
    if (role === 'formatting') return this._verifyFormatting(ref, text);
    throw new TypeError(`unknown artifact role: ${role}`);
  }

  async _verifyCompiledPlan(ref, text) {
    const plan = parseJsonText(text, `${ref.id}@${ref.version} (compiled)`);
    if (plan.kind !== 'semalume.compiled-plan') {
      throw new ValidationError(
        `compiled plan for ${ref.id}@${ref.version} has unexpected kind ${JSON.stringify(plan.kind)}`
      );
    }
    if (typeof plan.schema_version !== 'string') {
      throw new ValidationError(`compiled plan for ${ref.id}@${ref.version} is missing schema_version`);
    }
    checkSchemaVersion(`compiled plan ${ref.id} ${ref.version}`, plan.schema_version, this.supportedSchemaMajors);
    if (plan.plan_format_version !== 1) {
      throw new CompatibilityError(
        `compiled plan for ${ref.id}@${ref.version} has unsupported format version ${JSON.stringify(plan.plan_format_version)}`,
        { details: { language: ref.id, version: ref.version } }
      );
    }
    if (!isSha256(plan.checksum)) {
      throw new ValidationError(
        `compiled plan for ${ref.id}@${ref.version} has an invalid checksum`
      );
    }
    const without = {};
    for (const key of Object.keys(plan)) {
      if (key !== 'checksum') without[key] = plan[key];
    }
    const computed = 'sha256:' + (await sha256Hex(canonicalJson(without)));
    if (computed !== plan.checksum) {
      throw new ChecksumError(
        `checksum mismatch for ${ref.id}@${ref.version} (compiled plan): stored ${plan.checksum}, computed ${computed}`,
        { details: { expected: plan.checksum, computed } }
      );
    }
    if (plan.main_language !== ref.id) {
      throw new ValidationError(
        `compiled plan for ${ref.id}@${ref.version} declares main_language ${JSON.stringify(plan.main_language)}`
      );
    }
    const languages = Array.isArray(plan.languages) ? plan.languages : [];
    if (!languages.some((item) => item && item.id === ref.id)) {
      throw new ValidationError(
        `compiled plan for ${ref.id}@${ref.version} does not contain language ${ref.id}`
      );
    }
    const sources = Array.isArray(plan.sources) ? plan.sources : [];
    const source = sources.find((item) => item && item.language === ref.id);
    if (!source) {
      throw new ValidationError(
        `compiled plan for ${ref.id}@${ref.version} is missing source provenance`
      );
    }
    const checks = [
      ['semantics_checksum', ref.checksum],
      ['grammar_checksum', ref.grammar_checksum],
      ['source_hash', ref.source_hash],
    ];
    for (const [field, expected] of checks) {
      if (expected !== undefined && source[field] !== expected) {
        throw new ChecksumError(
          `checksum mismatch for ${ref.id}@${ref.version} (compiled plan ${field}): expected ${expected}, plan declares ${JSON.stringify(source[field])}`,
          { details: { expected, actual: source[field] } }
        );
      }
    }
    return plan;
  }

  async _verifyPackage(ref, text) {
    const pkg = parseJsonText(text, `${ref.id}@${ref.version} (package)`);
    if (pkg.kind !== undefined && pkg.kind !== 'semalume.language-package') {
      throw new ValidationError(
        `package for ${ref.id}@${ref.version} has unexpected kind ${JSON.stringify(pkg.kind)}`
      );
    }
    if (pkg.id !== ref.id) {
      throw new ChecksumError(
        `package id mismatch for ${ref.id}@${ref.version}: package declares ${JSON.stringify(pkg.id)}`
      );
    }
    if (pkg.version !== undefined && pkg.version !== ref.version) {
      throw new ChecksumError(
        `package version mismatch for ${ref.id}@${ref.version}: package declares ${JSON.stringify(pkg.version)}`
      );
    }
    if (pkg.schema_version !== undefined) {
      checkSchemaVersion(`language ${ref.id} ${ref.version}`, pkg.schema_version, this.supportedSchemaMajors);
    }
    const artifacts = pkg.artifacts || {};
    const grammar = artifacts.grammar || {};
    const semantics = artifacts.semantics || {};
    if (grammar.checksum !== ref.grammar_checksum) {
      throw new ChecksumError(
        `checksum mismatch for ${ref.id}@${ref.version} (package): grammar checksum ${grammar.checksum} does not match bundle entry ${ref.grammar_checksum}`
      );
    }
    if (semantics.checksum !== ref.checksum) {
      throw new ChecksumError(
        `checksum mismatch for ${ref.id}@${ref.version} (package): semantics checksum ${semantics.checksum} does not match bundle entry ${ref.checksum}`
      );
    }
    if (grammar.source_hash !== undefined && grammar.source_hash !== ref.source_hash) {
      throw new ChecksumError(
        `source hash mismatch for ${ref.id}@${ref.version} (package): ${grammar.source_hash} does not match bundle entry ${ref.source_hash}`
      );
    }
    return pkg;
  }

  async _verifyGrammar(ref, text) {
    const grammar = parseJsonText(text, `${ref.id}@${ref.version} (grammar)`);
    if (grammar.schema_version !== undefined) {
      checkSchemaVersion(
        `language ${ref.id} ${ref.version} grammar`,
        grammar.schema_version,
        this.supportedSchemaMajors
      );
    }
    const without = {};
    for (const key of Object.keys(grammar)) {
      if (key !== 'checksum' && key !== 'byte_checksum') without[key] = grammar[key];
    }
    const computed = 'sha256:' + (await sha256Hex(canonicalJson(without)));
    if (computed !== ref.grammar_checksum) {
      throw new ChecksumError(
        `checksum mismatch for ${ref.id}@${ref.version} (grammar): bundle entry ${ref.grammar_checksum}, computed ${computed}`,
        { details: { expected: ref.grammar_checksum, computed } }
      );
    }
    if (grammar.checksum !== undefined && grammar.checksum !== ref.grammar_checksum) {
      throw new ChecksumError(
        `checksum mismatch for ${ref.id}@${ref.version} (grammar): recorded checksum ${grammar.checksum} does not match bundle entry ${ref.grammar_checksum}`
      );
    }
    if (grammar.source_hash !== undefined) {
      const sourceHash = String(grammar.source_hash).startsWith('sha256:')
        ? String(grammar.source_hash)
        : 'sha256:' + String(grammar.source_hash);
      if (sourceHash !== ref.source_hash) {
        throw new ChecksumError(
          `source hash mismatch for ${ref.id}@${ref.version} (grammar): bundle entry ${ref.source_hash}, grammar declares ${sourceHash}`
        );
      }
    }
    return grammar;
  }

  async _verifySemantics(ref, text) {
    const semantics = parseJsonText(text, `${ref.id}@${ref.version} (semantics)`);
    if (semantics.kind !== undefined && semantics.kind !== 'semalume.semantics') {
      throw new ValidationError(
        `semantics for ${ref.id}@${ref.version} has unexpected kind ${JSON.stringify(semantics.kind)}`
      );
    }
    if (semantics.language !== ref.id) {
      throw new ChecksumError(
        `semantics language mismatch for ${ref.id}@${ref.version}: semantics declares ${JSON.stringify(semantics.language)}`
      );
    }
    if (semantics.schema_version !== undefined) {
      checkSchemaVersion(`language ${ref.id} ${ref.version}`, semantics.schema_version, this.supportedSchemaMajors);
    }
    const without = {};
    for (const key of Object.keys(semantics)) {
      if (key !== 'checksum') without[key] = semantics[key];
    }
    const computed = 'sha256:' + (await sha256Hex(canonicalJson(without)));
    if (computed !== ref.checksum) {
      throw new ChecksumError(
        `checksum mismatch for ${ref.id}@${ref.version} (semantics): bundle entry ${ref.checksum}, computed ${computed}`,
        { details: { expected: ref.checksum, computed } }
      );
    }
    if (semantics.checksum !== undefined && semantics.checksum !== ref.checksum) {
      throw new ChecksumError(
        `checksum mismatch for ${ref.id}@${ref.version} (semantics): recorded checksum ${semantics.checksum} does not match bundle entry ${ref.checksum}`
      );
    }
    if (
      semantics.grammar &&
      semantics.grammar.checksum !== undefined &&
      semantics.grammar.checksum !== ref.grammar_checksum
    ) {
      throw new ChecksumError(
        `grammar pairing mismatch for ${ref.id}@${ref.version}: semantics references grammar ${semantics.grammar.checksum}, bundle entry ${ref.grammar_checksum}`
      );
    }
    if (
      semantics.vocabulary_version !== undefined &&
      semantics.vocabulary_version !== this.manifest.vocabulary_version
    ) {
      throw new CompatibilityError(
        `vocabulary version mismatch: language ${ref.id} ${ref.version} semantics was compiled against vocabulary_version ${semantics.vocabulary_version}, bundle ${this.manifest.bundle_version} targets ${this.manifest.vocabulary_version}`,
        {
          details: {
            recorded: semantics.vocabulary_version,
            loaded: this.manifest.vocabulary_version,
            language: ref.id,
          },
        }
      );
    }
    return semantics;
  }

  async _verifyTheme(ref, text) {
    const theme = parseJsonText(text, `${ref.id}@${ref.version} (theme)`);
    if (theme.kind !== 'semalume.theme') {
      throw new ValidationError(
        `theme for ${ref.id}@${ref.version} has unexpected kind ${JSON.stringify(theme.kind)}`
      );
    }
    if (theme.schema_version !== undefined) {
      checkSchemaVersion(`theme ${ref.id} ${ref.version}`, theme.schema_version, this.supportedSchemaMajors);
    }
    const without = {};
    for (const key of Object.keys(theme)) {
      if (key !== 'checksum') without[key] = theme[key];
    }
    const computed = 'sha256:' + (await sha256Hex(canonicalJson(without)));
    if (theme.checksum !== computed) {
      throw new ChecksumError(
        `checksum mismatch for ${ref.id}@${ref.version} (theme): recorded checksum ${theme.checksum} does not match computed ${computed}`,
        { details: { expected: ref.checksum, computed } }
      );
    }
    if (computed !== ref.checksum) {
      throw new ChecksumError(
        `checksum mismatch for ${ref.id}@${ref.version} (theme): entry ${ref.checksum}, computed ${computed}`,
        { details: { expected: ref.checksum, computed } }
      );
    }
    if (theme.id !== ref.id) {
      throw new ChecksumError(
        `theme id mismatch for ${ref.id}@${ref.version}: theme declares ${JSON.stringify(theme.id)}`
      );
    }
    if (
      theme.vocabulary_version !== undefined &&
      this.manifest.vocabulary_version !== undefined &&
      theme.vocabulary_version !== this.manifest.vocabulary_version
    ) {
      throw new CompatibilityError(
        `vocabulary version mismatch: theme ${ref.id} ${ref.version} was compiled against vocabulary_version ${theme.vocabulary_version}, ${this.sourceLabel} targets ${this.manifest.vocabulary_version}`,
        {
          details: {
            recorded: theme.vocabulary_version,
            loaded: this.manifest.vocabulary_version,
            theme: ref.id,
          },
        }
      );
    }
    return theme;
  }

  async _verifyFormatting(ref, text) {
    const formatting = parseJsonText(text, `${ref.id}@${ref.version} (formatting)`);
    if (formatting.kind !== 'semalume.formatting') {
      throw new ValidationError(
        `formatting for ${ref.id}@${ref.version} has unexpected kind ${JSON.stringify(formatting.kind)}`
      );
    }
    if (formatting.schema_version !== undefined) {
      checkSchemaVersion(
        `formatting ${ref.id} ${ref.version}`,
        formatting.schema_version,
        this.supportedSchemaMajors
      );
    }
    const without = {};
    for (const key of Object.keys(formatting)) {
      if (key !== 'checksum') without[key] = formatting[key];
    }
    const computed = 'sha256:' + (await sha256Hex(canonicalJson(without)));
    if (formatting.checksum !== undefined && formatting.checksum !== computed) {
      throw new ChecksumError(
        `checksum mismatch for ${ref.id}@${ref.version} (formatting): recorded checksum ${formatting.checksum} does not match computed ${computed}`
      );
    }
    if (computed !== ref.checksum) {
      throw new ChecksumError(
        `checksum mismatch for ${ref.id}@${ref.version} (formatting): entry ${ref.checksum}, computed ${computed}`,
        { details: { expected: ref.checksum, computed } }
      );
    }
    const language = formatting.language !== undefined ? formatting.language : formatting.id;
    if (language !== undefined && language !== ref.id) {
      throw new ChecksumError(
        `formatting language mismatch for ${ref.id}@${ref.version}: formatting declares ${JSON.stringify(language)}`
      );
    }
    return formatting;
  }

  async _verifyVocabulary(text) {
    const vocabulary = parseJsonText(text, `vocabulary@${this.manifest.vocabulary_version}`);
    if (vocabulary.kind !== undefined && vocabulary.kind !== 'semalume.vocabulary') {
      throw new ValidationError(
        `vocabulary document has unexpected kind ${JSON.stringify(vocabulary.kind)}`
      );
    }
    if (vocabulary.schema_version !== undefined) {
      checkSchemaVersion(
        `vocabulary ${vocabulary.version || this.manifest.vocabulary_version}`,
        vocabulary.schema_version,
        this.supportedSchemaMajors
      );
    }
    if (vocabulary.version !== this.manifest.vocabulary_version) {
      throw new CompatibilityError(
        `vocabulary version mismatch: ${this.sourceLabel} requires vocabulary_version ${this.manifest.vocabulary_version}, vocabulary document declares ${vocabulary.version}`,
        {
          details: {
            recorded: this.manifest.vocabulary_version,
            loaded: vocabulary.version,
            bundle_version: this.manifest.bundle_version,
          },
        }
      );
    }
    return vocabulary;
  }

  _vocabularyUrls(descriptor) {
    return [this._resolveUrl(descriptor.path)].filter(Boolean);
  }

  loadVocabulary() {
    if (!this._vocabularyPromise) {
      const descriptor = this.manifest.vocabulary;
      const spec = {
        context: `vocabulary@${this.manifest.vocabulary_version} (${descriptor.path})`,
        missingMessage: `missing artifact vocabulary@${this.manifest.vocabulary_version} (${descriptor.path}): run \`semalume data install vocabulary\` or \`semalume data fetch semalume.bundle.json\``,
        cacheSubkey: `file:${descriptor.path}`,
        relativePath: descriptor.path,
        urls: this._vocabularyUrls(descriptor),
        expectedSha: descriptor.sha256,
        verify: async (info) => ({ parsed: await this._verifyVocabulary(info.text) }),
      };
      this._vocabularyPromise = (async () => {
        const loaded = await this._obtainFile(spec);
        this._vocabulary = {
          parsed: loaded.parsed,
          text: loaded.text,
          source: loaded.source,
          sha256: descriptor.sha256,
          version: this.manifest.vocabulary_version,
        };
        return this._vocabulary;
      })();
      this._vocabularyPromise.catch(() => {
        this._vocabularyPromise = null;
      });
    }
    return this._vocabularyPromise;
  }

  async loadTheme(token, options = {}) {
    const id = await this.resolveId('theme', token);
    const list = this._refsByKindId.get('theme:' + id) || [];
    const ref = this._selectRef('theme', id, options.version);
    if (!ref) throw this._versionMismatchError('theme', id, options.version, list);
    const key = `${id}@${ref.version}`;
    if (this._themes.has(key)) return this._themes.get(key);
    const promise = this._buildTheme(ref);
    this._themes.set(key, promise);
    try {
      return await promise;
    } catch (error) {
      this._themes.delete(key);
      throw error;
    }
  }

  async _buildTheme(ref) {
    const loaded = await this._loadRole(ref, 'theme');
    return {
      kind: 'theme',
      id: ref.id,
      version: ref.version,
      entry: ref,
      text: loaded.text,
      parsed: loaded.parsed,
      checksum: ref.checksum,
      source: loaded.source,
    };
  }

  async loadFormatting(token, options = {}) {
    const id = await this.resolveId('formatting', token);
    const list = this._refsByKindId.get('formatting:' + id) || [];
    const ref = this._selectRef('formatting', id, options.version);
    if (!ref) throw this._versionMismatchError('formatting', id, options.version, list);
    const key = `${id}@${ref.version}`;
    if (this._formatting.has(key)) return this._formatting.get(key);
    const promise = this._buildFormatting(ref);
    this._formatting.set(key, promise);
    try {
      return await promise;
    } catch (error) {
      this._formatting.delete(key);
      throw error;
    }
  }

  async _buildFormatting(ref) {
    const loaded = await this._loadRole(ref, 'formatting');
    return {
      kind: 'formatting',
      id: ref.id,
      version: ref.version,
      entry: ref,
      text: loaded.text,
      parsed: loaded.parsed,
      checksum: ref.checksum,
      source: loaded.source,
    };
  }

  async _collectClosure(ref) {
    const visited = new Set([ref.id]);
    const collected = [];
    const visit = async (currentRef) => {
      const roles = await this._loadRoles(currentRef);
      const embedded = Array.isArray(roles.semantics.parsed.embedded) ? roles.semantics.parsed.embedded : [];
      for (const item of embedded) {
        const targetId = item && typeof item === 'object' ? item.language : null;
        if (!targetId || visited.has(targetId)) continue;
        const targetRef = this._languageEntries.get(targetId);
        if (!targetRef) {
          throw new CompatibilityError(
            `language ${currentRef.id} ${currentRef.version} declares embedded language ${targetId}, which is missing from ${this.sourceLabel}; run \`semalume data install ${targetId}\``,
            { details: { language: currentRef.id, missing: targetId } }
          );
        }
        visited.add(targetId);
        const targetRoles = await this._loadRoles(targetRef);
        collected.push({ id: targetId, version: targetRef.version, roles: targetRoles });
        await visit(targetRef);
      }
    };
    await visit(ref);
    const sortedIds = collected.map((item) => item.id).sort();
    if (Array.isArray(ref.embedded)) {
      const declared = [...ref.embedded].sort();
      if (sortedIds.length !== declared.length || sortedIds.some((value, index) => value !== declared[index])) {
        throw new CompatibilityError(
          `language ${ref.id} ${ref.version} embedded closure mismatch: ${this.sourceKind} declares ${JSON.stringify(ref.embedded)}, semantics closure is ${JSON.stringify(sortedIds)}`,
          { details: { language: ref.id, declared: ref.embedded, computed: sortedIds } }
        );
      }
    }
    const byId = new Map(collected.map((item) => [item.id, item]));
    return sortedIds.map((id) => byId.get(id));
  }

  async _buildLanguage(ref) {
    const id = ref.id;
    await this.loadVocabulary();
    const roles = await this._loadRoles(ref);
    const closure = await this._collectClosure(ref);
    const embedded = closure.map((item) => {
      const entry = {
        language: item.id,
        grammarJson: item.roles.grammar.text,
        classificationJson: item.roles.semantics.text,
      };
      if (item.roles.compiled) entry.compiledPlanJson = item.roles.compiled.text;
      return entry;
    });
    const { Runtime } = require('./index.js');
    const compiledPlanJson = roles.compiled ? roles.compiled.text : undefined;
    let runtime;
    try {
      runtime = new Runtime(roles.grammar.text, roles.semantics.text, id, embedded, compiledPlanJson);
    } catch (error) {
      const message = error && error.message ? error.message : String(error);
      throw new SemalumeError(`failed to construct runtime for language ${id} ${ref.version}: ${message}`, {
        code: 'runtime_error',
        cause: error,
      });
    }
    return {
      id,
      language: id,
      version: ref.version,
      entry: ref,
      package: roles.package.parsed,
      grammar: roles.grammar.parsed,
      semantics: roles.semantics.parsed,
      texts: {
        package: roles.package.text,
        grammar: roles.grammar.text,
        semantics: roles.semantics.text,
        ...(roles.compiled ? { compiled: roles.compiled.text } : {}),
      },
      embedded: closure.map((item) => item.id),
      embeddedEntries: embedded,
      runtime,
      vocabulary: this._vocabulary,
      checksums: {
        semantics: ref.checksum,
        grammar: ref.grammar_checksum,
        source_hash: ref.source_hash,
      },
      tokenize(input, entry) {
        return runtime.tokenize(input, entry);
      },
      tokenizeJson(input, entry) {
        return runtime.tokenizeJson(input, entry);
      },
      semanticTokensJson(input, encoding = 'utf-16', entry) {
        return runtime.semanticTokensJson(input, encoding, entry);
      },
      editorTokensJson(input, encoding = 'utf-16', entry) {
        return runtime.editorTokensJson(input, encoding, entry);
      },
      formatJson(...args) {
        return runtime.formatJson(...args);
      },
      renderHtml(input, themeJson, entry) {
        return runtime.renderHtml(input, themeJson, entry);
      },
    };
  }

  async loadLanguage(token, options = {}) {
    const id = await this.resolveLanguageId(token);
    const ref = this._selectRef('language', id, options.version);
    if (!ref) {
      throw this._versionMismatchError(
        'language',
        id,
        options.version,
        this._refsByKindId.get('language:' + id) || []
      );
    }
    const key = `${id}@${ref.version}`;
    if (this._languages.has(key)) return this._languages.get(key);
    const promise = this._buildLanguage(ref);
    this._languages.set(key, promise);
    try {
      return await promise;
    } catch (error) {
      this._languages.delete(key);
      throw error;
    }
  }

  async describeLanguages() {
    const refs = Array.from(this._languageEntries.values()).sort((left, right) =>
      left.id < right.id ? -1 : left.id > right.id ? 1 : 0
    );
    const described = [];
    for (const ref of refs) {
      let pkg = null;
      try {
        pkg = (await this._loadRole(ref, 'package')).parsed;
      } catch (error) {
        if (!(error instanceof MissingArtifactError)) throw error;
      }
      described.push({
        id: ref.id,
        version: ref.version,
        title: pkg && pkg.title ? pkg.title : ref.id,
        aliases: pkg && Array.isArray(pkg.aliases) ? [...pkg.aliases] : [],
        embedded: Array.isArray(ref.embedded) ? [...ref.embedded] : [],
        checksum: ref.checksum,
        grammar_checksum: ref.grammar_checksum,
        source_hash: ref.source_hash,
      });
    }
    return described;
  }

  entries() {
    return sortRefs(this.manifest.entries);
  }
}

class BundleLoader extends ArtifactLoader {
  static async fromUrl(manifestUrl, options = {}) {
    const fetcher = options.fetch || defaultFetch;
    let result;
    try {
      result = await fetcher(manifestUrl);
    } catch (error) {
      throw new MissingArtifactError(
        `could not fetch bundle manifest ${manifestUrl}: ${error && error.message ? error.message : error}`,
        { cause: error }
      );
    }
    const normalized = await readFetchedBytes(result);
    if (!normalized.ok) {
      throw new MissingArtifactError(
        `missing bundle manifest ${manifestUrl} (HTTP ${normalized.status || 'error'}): run \`semalume data fetch semalume.bundle.json\``,
        { details: { url: manifestUrl, status: normalized.status || 0 } }
      );
    }
    const manifestText = bytesToText(normalized.bytes);
    let manifest;
    try {
      manifest = JSON.parse(manifestText);
    } catch (error) {
      throw new ValidationError(
        `bundle manifest ${manifestUrl} is not valid JSON: ${error && error.message ? error.message : error}`,
        { cause: error }
      );
    }
    const loader = new BundleLoader({
      ...options,
      manifest,
      manifestRaw: manifestText,
      manifestUrl,
      baseUrl: options.baseUrl || directoryUrlFrom(manifestUrl),
      fetch: options.fetch || null,
      offline: options.offline !== undefined ? !!options.offline : false,
    });
    await loader._verifyManifest();
    return loader;
  }

  static async fromPreloaded(preloaded, options = {}) {
    if (!preloaded || typeof preloaded !== 'object') {
      throw new TypeError('fromPreloaded expects { manifest, files }');
    }
    let manifest = preloaded.manifest;
    let files = preloaded.files !== undefined ? preloaded.files : options.files;
    if (!manifest && preloaded.kind === 'semalume.bundle') {
      manifest = preloaded;
    }
    let manifestText = null;
    if (
      typeof manifest === 'string' ||
      manifest instanceof Uint8Array ||
      (typeof Buffer !== 'undefined' && Buffer.isBuffer(manifest))
    ) {
      manifestText = bytesToText(manifest);
      try {
        manifest = JSON.parse(manifestText);
      } catch (error) {
        throw new ValidationError(
          `preloaded bundle manifest is not valid JSON: ${error && error.message ? error.message : error}`,
          { cause: error }
        );
      }
    }
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
      throw new ValidationError('preloaded bundle requires a manifest object or JSON text');
    }
    const declaredUrl = preloaded.url || preloaded.manifestUrl || options.manifestUrl || null;
    const loader = new BundleLoader({
      ...options,
      manifest,
      manifestRaw: manifestText,
      manifestUrl: declaredUrl,
      baseUrl: options.baseUrl || (declaredUrl ? directoryUrlFrom(declaredUrl) : null),
      files: files !== undefined && files !== null ? files : {},
      fetch: options.fetch || null,
      offline: options.offline !== undefined ? !!options.offline : !options.fetch,
    });
    await loader._verifyManifest();
    return loader;
  }

  static async fromDirectory(directory, options = {}) {
    if (!isNodeRuntime()) throw new Error('BundleLoader.fromDirectory is only available in Node');
    const path = require('node:path');
    return BundleLoader.fromPath(path.join(path.resolve(directory), 'semalume.bundle.json'), options);
  }

  // Loads a bundle from a filesystem manifest path in Node; relative file
  // references in the manifest resolve against the manifest's directory.
  static async fromPath(manifestPath, options = {}) {
    if (!isNodeRuntime()) throw new Error('BundleLoader.fromPath is only available in Node');
    const fs = require('node:fs');
    const path = require('node:path');
    const { pathToFileURL } = require('node:url');
    const absolute = path.resolve(manifestPath);
    const root = path.dirname(absolute);
    let manifestBytes;
    try {
      manifestBytes = fs.readFileSync(absolute);
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        throw new MissingArtifactError(
          `missing bundle manifest ${absolute}: run \`semalume data fetch semalume.bundle.json\``,
          { cause: error }
        );
      }
      throw error;
    }
    const manifestText = manifestBytes.toString('utf8');
    let manifest;
    try {
      manifest = JSON.parse(manifestText);
    } catch (error) {
      throw new ValidationError(
        `bundle manifest ${absolute} is not valid JSON: ${error && error.message ? error.message : error}`,
        { cause: error }
      );
    }
    const readFile = async (relativePath) => {
      const target = path.resolve(root, relativePath);
      if (target !== root && !target.startsWith(root + path.sep)) return null;
      try {
        return await fs.promises.readFile(target);
      } catch (error) {
        if (error && (error.code === 'ENOENT' || error.code === 'EISDIR')) return null;
        throw error;
      }
    };
    const loader = new BundleLoader({
      ...options,
      manifest,
      manifestRaw: manifestText,
      files: options.files || readFile,
      manifestUrl: pathToFileURL(absolute).href,
      baseUrl: options.baseUrl || pathToFileURL(root.endsWith(path.sep) ? root : root + path.sep).href,
      fetch: options.fetch || null,
      offline: options.offline !== undefined ? !!options.offline : !options.fetch,
    });
    await loader._verifyManifest();
    return loader;
  }

  async _verifyManifest() {
    const manifest = this.manifest;
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
      throw new ValidationError('bundle manifest must be a JSON object');
    }
    if (manifest.kind !== 'semalume.bundle') {
      throw new ValidationError(`bundle manifest kind must be "semalume.bundle", got ${JSON.stringify(manifest.kind)}`);
    }
    if (typeof manifest.bundle_version !== 'string' || !manifest.bundle_version) {
      throw new ValidationError('bundle manifest is missing bundle_version');
    }
    const bundleLabel = `bundle ${manifest.bundle_version}`;
    checkSchemaVersion(bundleLabel, manifest.schema_version, this.supportedSchemaMajors);
    if (!isSha256(manifest.checksum)) {
      throw new ValidationError(`${bundleLabel} has an invalid or missing checksum`);
    }
    const copy = {};
    for (const key of Object.keys(manifest)) {
      if (key !== 'checksum') copy[key] = manifest[key];
    }
    const computed = 'sha256:' + (await sha256Hex(canonicalJson(copy)));
    if (computed !== manifest.checksum) {
      throw new ChecksumError(
        `${bundleLabel} manifest checksum mismatch: expected ${manifest.checksum}, computed ${computed}`,
        { details: { expected: manifest.checksum, computed } }
      );
    }
    checkRuntimeCompat(manifest, this.runtimeVersion);
    const vocabulary = manifest.vocabulary;
    if (
      !vocabulary ||
      typeof vocabulary !== 'object' ||
      typeof vocabulary.path !== 'string' ||
      !isSha256(vocabulary.sha256)
    ) {
      throw new ValidationError(`${bundleLabel} has an invalid vocabulary descriptor (expected path and sha256)`);
    }
    if (typeof manifest.vocabulary_version !== 'string' || !manifest.vocabulary_version) {
      throw new ValidationError(`${bundleLabel} is missing vocabulary_version`);
    }
    parseVersionString(manifest.vocabulary_version, `${bundleLabel} vocabulary_version`);
    if (!Array.isArray(manifest.entries) || manifest.entries.length === 0) {
      throw new ValidationError(`${bundleLabel} must have at least one entry`);
    }
    this._entries = new Map();
    this._languageEntries = new Map();
    this._refsByKindId = new Map();
    const seen = new Set();
    let previousSortKey = null;
    for (const ref of manifest.entries) {
      if (!ref || typeof ref !== 'object' || Array.isArray(ref)) {
        throw new ValidationError(`${bundleLabel} has a non-object entry`);
      }
      if (!ref.kind || !ref.id || !ref.version) {
        throw new ValidationError(`${bundleLabel} has an entry missing kind/id/version`);
      }
      if (!['language', 'theme', 'formatting'].includes(ref.kind)) {
        throw new ValidationError(`${bundleLabel} entry ${ref.id} has invalid kind ${JSON.stringify(ref.kind)}`);
      }
      if (!isSha256(ref.checksum)) {
        throw new ValidationError(`${bundleLabel} entry ${ref.kind} ${ref.id} has an invalid checksum`);
      }
      const pair = ref.kind + ':' + ref.id;
      if (seen.has(pair)) {
        throw new ValidationError(`${bundleLabel} has a duplicate entry for ${ref.kind} ${ref.id}`);
      }
      seen.add(pair);
      const sortKey = ref.kind + '\u0000' + ref.id;
      if (previousSortKey !== null && sortKey < previousSortKey) {
        throw new ValidationError(`${bundleLabel} entries are not sorted by (kind, id)`);
      }
      previousSortKey = sortKey;
      if (ref.kind === 'language') {
        if (ref.schema_version === undefined) {
          throw new ValidationError(`${bundleLabel} language ${ref.id} ${ref.version} is missing schema_version`);
        }
        checkSchemaVersion(
          `language ${ref.id} ${ref.version}`,
          ref.schema_version,
          this.supportedSchemaMajors
        );
        if (!isSha256(ref.grammar_checksum)) {
          throw new ValidationError(`${bundleLabel} language ${ref.id} ${ref.version} has an invalid grammar_checksum`);
        }
        if (!isSha256(ref.source_hash)) {
          throw new ValidationError(`${bundleLabel} language ${ref.id} ${ref.version} has an invalid source_hash`);
        }
        if (!Array.isArray(ref.embedded) || ref.embedded.some((item) => typeof item !== 'string')) {
          throw new ValidationError(`${bundleLabel} language ${ref.id} ${ref.version} has an invalid embedded list`);
        }
      } else if (ref.schema_version !== undefined) {
        checkSchemaVersion(
          `${ref.kind} ${ref.id} ${ref.version}`,
          ref.schema_version,
          this.supportedSchemaMajors
        );
      }
      this._indexRef(ref);
    }
    this._finalizeEntryIndex();
    for (const [id, ref] of this._languageEntries) {
      const missing = ref.embedded.filter((embeddedId) => !this._languageEntries.has(embeddedId) || embeddedId === id);
      if (missing.length > 0) {
        throw new CompatibilityError(
          `language ${id} ${ref.version} embedded closure is incomplete in ${bundleLabel}: missing embedded language(s) ${missing.join(', ')}; run \`semalume data install ${missing.join(' ')}\``,
          { details: { language: id, version: ref.version, missing } }
        );
      }
    }
    this._verified = true;
  }

}

module.exports = {
  ArtifactLoader,
  BundleLoader,
  SemalumeError,
  MissingArtifactError,
  ChecksumError,
  CompatibilityError,
  ValidationError,
  SchemaError,
  NotFoundError,
  GrammarError,
  InputError,
  IoError,
  parseVersionString,
  compareVersions,
  parseVersionConstraint,
  checkSchemaVersion,
  checkRuntimeCompat,
  SUPPORTED_SCHEMA_MAJORS,
  defaultFetch,
  readFetchedBytes,
  parseJsonText,
  directoryUrlFrom,
  ensureDirectoryUrl,
  contentAddressDigest,
};
