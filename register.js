'use strict';

// semalume.register loader: a portable, platform-independent routing table
// from application grammar/theme/formatting keys to artifact ids and fetch
// sources (bundle manifests or registry indexes). Loading the register touches
// only the register; a source's manifest/index and artifact files are fetched
// lazily on first use of a key and cached per source, so a session downloads
// only the artifacts it actually uses. Works in browsers (fetch + Web Crypto +
// IndexedDB/Cache Storage/localStorage), workers, and Node (file: URLs and
// filesystem paths, node:crypto, FileStorage, preloaded data).

const {
  canonicalJson,
  bytesToText,
  sha256Hex,
  isSha256,
  isNodeRuntime,
} = require('./canonical.js');
const {
  BundleLoader,
  MissingArtifactError,
  ChecksumError,
  ValidationError,
  checkSchemaVersion,
  parseVersionConstraint,
  defaultFetch,
  readFetchedBytes,
  parseJsonText,
  SUPPORTED_SCHEMA_MAJORS,
} = require('./bundle.js');
const { RegistryLoader } = require('./registry.js');
const { RUNTIME_VERSION } = require('./version.js');

const REGISTER_KIND = 'semalume.register';
const REGISTER_FIELDS = [
  'kind',
  'schema_version',
  'id',
  'title',
  'description',
  'checksum',
  'default_source',
  'sources',
  'grammars',
  'themes',
  'formatting',
];
const BINDING_SECTIONS = [
  ['grammars', 'language'],
  ['themes', 'theme'],
  ['formatting', 'formatting'],
];
const SOURCE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/+!#-]*$/;
const REGISTER_ID_RE = /^[a-z0-9][a-z0-9._-]*$/;
const LOCATION_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

function validateSource(spec, label) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new ValidationError(`${label} must be an object`);
  }
  if (spec.kind === 'bundle') {
    for (const key of Object.keys(spec)) {
      if (!['kind', 'manifest', 'base_url'].includes(key)) {
        throw new ValidationError(`${label} has unexpected property ${JSON.stringify(key)}`);
      }
    }
    if (typeof spec.manifest !== 'string' || spec.manifest.length === 0) {
      throw new ValidationError(`${label} bundle source requires a non-empty manifest location`);
    }
    if (spec.base_url !== undefined && (typeof spec.base_url !== 'string' || spec.base_url.length === 0)) {
      throw new ValidationError(`${label} base_url must be a non-empty string`);
    }
    return 'bundle';
  }
  if (spec.kind === 'registry') {
    for (const key of Object.keys(spec)) {
      if (!['kind', 'index', 'mirrors'].includes(key)) {
        throw new ValidationError(`${label} has unexpected property ${JSON.stringify(key)}`);
      }
    }
    if (typeof spec.index !== 'string' || spec.index.length === 0) {
      throw new ValidationError(`${label} registry source requires a non-empty index location`);
    }
    if (spec.mirrors !== undefined) {
      if (
        !Array.isArray(spec.mirrors) ||
        spec.mirrors.some((mirror) => typeof mirror !== 'string' || mirror.length === 0)
      ) {
        throw new ValidationError(`${label} mirrors must be an array of non-empty location strings`);
      }
    }
    return 'registry';
  }
  throw new ValidationError(
    `${label} has unsupported kind ${JSON.stringify(spec.kind)} (expected "bundle" or "registry")`
  );
}

function validateBinding(binding, label, sources, hasDefaultSource) {
  if (typeof binding === 'string') {
    if (binding.length === 0) {
      throw new ValidationError(`${label} artifact id must be a non-empty string`);
    }
    if (!hasDefaultSource) {
      throw new ValidationError(`${label} has no source and the register has no default_source`);
    }
    return;
  }
  if (!binding || typeof binding !== 'object' || Array.isArray(binding)) {
    throw new ValidationError(`${label} must be an artifact id string or a binding object`);
  }
  for (const key of Object.keys(binding)) {
    if (!['id', 'version', 'source'].includes(key)) {
      throw new ValidationError(`${label} has unexpected property ${JSON.stringify(key)}`);
    }
  }
  if (binding.id !== undefined && (typeof binding.id !== 'string' || binding.id.length === 0)) {
    throw new ValidationError(`${label} id must be a non-empty string`);
  }
  if (binding.version !== undefined) {
    if (typeof binding.version !== 'string' || binding.version.length === 0) {
      throw new ValidationError(`${label} version must be a non-empty string`);
    }
    parseVersionConstraint(binding.version, `${label} version`);
  }
  if (binding.source !== undefined) {
    if (typeof binding.source === 'string') {
      if (!sources[binding.source]) {
        throw new ValidationError(
          `${label} references unknown source ${JSON.stringify(binding.source)}; defined sources: ${
            Object.keys(sources).join(', ') || 'none'
          }`
        );
      }
    } else {
      validateSource(binding.source, `${label} source`);
    }
  } else if (!hasDefaultSource) {
    throw new ValidationError(`${label} has no source and the register has no default_source`);
  }
}

function validateRegister(value, options = {}) {
  const supportedSchemaMajors = options.supportedSchemaMajors || SUPPORTED_SCHEMA_MAJORS;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ValidationError('register document must be a JSON object');
  }
  if (value.kind !== REGISTER_KIND) {
    throw new ValidationError(
      `register kind must be "${REGISTER_KIND}", got ${JSON.stringify(value.kind)}`
    );
  }
  if (value.schema_version === undefined || value.schema_version === null) {
    throw new ValidationError('register is missing schema_version');
  }
  checkSchemaVersion('register', value.schema_version, supportedSchemaMajors);
  for (const key of Object.keys(value)) {
    if (!REGISTER_FIELDS.includes(key)) {
      throw new ValidationError(`register has unexpected property ${JSON.stringify(key)}`);
    }
  }
  if (value.id !== undefined && (typeof value.id !== 'string' || !REGISTER_ID_RE.test(value.id))) {
    throw new ValidationError(`register id ${JSON.stringify(value.id)} is invalid`);
  }
  if (value.title !== undefined && (typeof value.title !== 'string' || value.title.length === 0)) {
    throw new ValidationError('register title must be a non-empty string');
  }
  if (value.description !== undefined && typeof value.description !== 'string') {
    throw new ValidationError('register description must be a string');
  }
  if (value.checksum !== undefined && !isSha256(value.checksum)) {
    throw new ValidationError('register checksum must be a sha256:<64 hex> string');
  }
  const sources = {};
  if (value.sources !== undefined) {
    if (!value.sources || typeof value.sources !== 'object' || Array.isArray(value.sources)) {
      throw new ValidationError('register sources must be an object');
    }
    for (const [name, spec] of Object.entries(value.sources)) {
      if (!SOURCE_NAME_RE.test(name)) {
        throw new ValidationError(`register source name ${JSON.stringify(name)} is invalid`);
      }
      validateSource(spec, `source ${JSON.stringify(name)}`);
      sources[name] = spec;
    }
  }
  const hasDefaultSource = value.default_source !== undefined;
  if (hasDefaultSource) {
    if (typeof value.default_source !== 'string' || value.default_source.length === 0) {
      throw new ValidationError('register default_source must be a source name string');
    }
    if (!sources[value.default_source]) {
      throw new ValidationError(
        `register default_source ${JSON.stringify(value.default_source)} is not defined in sources`
      );
    }
  }
  for (const [section] of BINDING_SECTIONS) {
    if (value[section] === undefined) continue;
    if (!value[section] || typeof value[section] !== 'object' || Array.isArray(value[section])) {
      throw new ValidationError(`register ${section} must be an object`);
    }
    for (const [key, binding] of Object.entries(value[section])) {
      if (!KEY_RE.test(key)) {
        throw new ValidationError(`register ${section} key ${JSON.stringify(key)} is invalid`);
      }
      validateBinding(binding, `register ${section} key ${JSON.stringify(key)}`, sources, hasDefaultSource);
    }
  }
  return value;
}

async function verifyRegisterChecksum(register) {
  if (register.checksum === undefined) return;
  const without = {};
  for (const key of Object.keys(register)) {
    if (key !== 'checksum') without[key] = register[key];
  }
  const computed = 'sha256:' + (await sha256Hex(canonicalJson(without)));
  if (computed !== register.checksum) {
    throw new ChecksumError(
      `register checksum mismatch: expected ${register.checksum}, computed ${computed}`,
      { details: { expected: register.checksum, computed } }
    );
  }
}

function normalizeBaseUrl(base) {
  if (base === undefined || base === null || base === '') return null;
  const text = String(base);
  if (LOCATION_SCHEME_RE.test(text)) return text;
  if (isNodeRuntime()) {
    const fs = require('node:fs');
    const path = require('node:path');
    const { pathToFileURL } = require('node:url');
    const absolute = path.resolve(process.cwd(), text);
    let isDirectory = text.endsWith('/') || text.endsWith(path.sep);
    if (!isDirectory) {
      try {
        isDirectory = fs.statSync(absolute).isDirectory();
      } catch (_error) {
        isDirectory = false;
      }
    }
    const target = isDirectory && !absolute.endsWith(path.sep) ? absolute + path.sep : absolute;
    return pathToFileURL(target).href;
  }
  return text;
}

function resolveLocationUrl(location, baseUrl, label) {
  if (typeof location !== 'string' || location.length === 0) {
    throw new ValidationError(`${label} must be a non-empty location string`);
  }
  if (LOCATION_SCHEME_RE.test(location)) return location;
  if (baseUrl) {
    try {
      return new URL(location, baseUrl).href;
    } catch (error) {
      throw new ValidationError(
        `invalid ${label} ${JSON.stringify(location)}: ${error && error.message ? error.message : error}`
      );
    }
  }
  if (isNodeRuntime()) {
    const path = require('node:path');
    const { pathToFileURL } = require('node:url');
    return pathToFileURL(path.resolve(process.cwd(), location)).href;
  }
  const pageBase =
    typeof globalThis.location !== 'undefined' && globalThis.location && globalThis.location.href
      ? globalThis.location.href
      : null;
  if (pageBase) {
    try {
      return new URL(location, pageBase).href;
    } catch (error) {
      throw new ValidationError(
        `invalid ${label} ${JSON.stringify(location)}: ${error && error.message ? error.message : error}`
      );
    }
  }
  throw new ValidationError(
    `${label} ${JSON.stringify(location)} is relative and no base location is available`
  );
}

function resolveRegisterRelativeLocation(location, registerBaseUrl, label) {
  if (typeof location !== 'string' || location.length === 0) {
    throw new ValidationError(`${label} must be a non-empty location string`);
  }
  if (LOCATION_SCHEME_RE.test(location)) return location;
  if (!registerBaseUrl) {
    throw new ValidationError(
      `${label} ${JSON.stringify(location)} is relative but the register has no base location; pass baseUrl (or load the register from a URL/path) or use an absolute location`
    );
  }
  try {
    return new URL(location, registerBaseUrl).href;
  } catch (error) {
    throw new ValidationError(
      `invalid ${label} ${JSON.stringify(location)}: ${error && error.message ? error.message : error}`
    );
  }
}

class RegisterLoader {
  constructor(register, options = {}) {
    this.register = register;
    this.locationUrl = options.locationUrl || null;
    this.location = options.location || null;
    this.runtimeVersion = options.runtimeVersion || RUNTIME_VERSION;
    this.supportedSchemaMajors = options.supportedSchemaMajors || SUPPORTED_SCHEMA_MAJORS;
    this.fetchImpl = options.fetch || null;
    this.offline = options.offline !== undefined ? !!options.offline : false;
    this._storageOption = options.storage || null;
    this._sources = new Map();
    this._handles = {
      language: new Map(),
      theme: new Map(),
      formatting: new Map(),
    };
  }

  static async fromUrl(location, options = {}) {
    const baseUrl = normalizeBaseUrl(options.baseUrl);
    const locationUrl = resolveLocationUrl(location, baseUrl, 'register location');
    const fetcher = options.fetch || defaultFetch;
    let result;
    try {
      result = await fetcher(locationUrl);
    } catch (error) {
      throw new MissingArtifactError(
        `could not fetch register ${locationUrl}: ${error && error.message ? error.message : error}`,
        { cause: error }
      );
    }
    const normalized = await readFetchedBytes(result);
    if (!normalized.ok) {
      throw new MissingArtifactError(
        `missing register ${locationUrl} (HTTP ${normalized.status || 'error'})`,
        { details: { url: locationUrl, status: normalized.status || 0 } }
      );
    }
    const register = parseJsonText(bytesToText(normalized.bytes), `register ${locationUrl}`);
    validateRegister(register, options);
    await verifyRegisterChecksum(register);
    return new RegisterLoader(register, { ...options, locationUrl, location });
  }

  static async fromPath(filePath, options = {}) {
    if (!isNodeRuntime()) throw new Error('RegisterLoader.fromPath is only available in Node');
    const path = require('node:path');
    const { pathToFileURL } = require('node:url');
    const absolute = path.resolve(filePath);
    return RegisterLoader.fromUrl(pathToFileURL(absolute).href, { ...options, location: filePath });
  }

  static async fromPreloaded(preloaded, options = {}) {
    let value = preloaded;
    if (
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      value.kind === undefined &&
      value.register !== undefined
    ) {
      value = value.register;
    }
    if (
      typeof value === 'string' ||
      value instanceof Uint8Array ||
      (typeof Buffer !== 'undefined' && Buffer.isBuffer(value))
    ) {
      value = parseJsonText(bytesToText(value), 'register');
    }
    validateRegister(value, options);
    await verifyRegisterChecksum(value);
    const baseUrl = normalizeBaseUrl(options.baseUrl);
    return new RegisterLoader(value, {
      ...options,
      locationUrl: baseUrl,
      location: options.location || null,
    });
  }

  has(kind, key) {
    const section = this._sectionFor(kind);
    const table = this.register[section];
    return !!table && Object.prototype.hasOwnProperty.call(table, key);
  }

  _sectionFor(kind) {
    if (kind === 'language' || kind === 'grammar') return 'grammars';
    if (kind === 'theme') return 'themes';
    if (kind === 'formatting') return 'formatting';
    throw new ValidationError(`unknown register kind: ${JSON.stringify(kind)}`);
  }

  _normalizeBinding(kind, key) {
    const section = this._sectionFor(kind);
    const table = this.register[section] || {};
    let binding;
    if (Object.prototype.hasOwnProperty.call(table, key)) {
      binding = table[key];
    } else if (this.register.default_source !== undefined) {
      return {
        kind,
        key,
        id: key,
        version: undefined,
        sourceName: this.register.default_source,
        sourceSpec: null,
      };
    } else {
      throw new MissingArtifactError(
        `register has no ${section} key ${JSON.stringify(key)} and no default_source`,
        { details: { kind, key, section } }
      );
    }
    if (typeof binding === 'string') {
      return {
        kind,
        key,
        id: binding,
        version: undefined,
        sourceName: this.register.default_source !== undefined ? this.register.default_source : null,
        sourceSpec: null,
      };
    }
    const source =
      binding.source !== undefined ? binding.source : this.register.default_source;
    if (source === undefined || source === null) {
      throw new ValidationError(
        `register ${section} key ${JSON.stringify(key)} has no source and the register has no default_source`
      );
    }
    if (typeof source === 'string') {
      return {
        kind,
        key,
        id: binding.id !== undefined ? binding.id : key,
        version: binding.version,
        sourceName: source,
        sourceSpec: null,
      };
    }
    return {
      kind,
      key,
      id: binding.id !== undefined ? binding.id : key,
      version: binding.version,
      sourceName: null,
      sourceSpec: source,
    };
  }

  _sourceSpecFor(binding, label) {
    if (binding.sourceName !== null && binding.sourceName !== undefined) {
      const sources = this.register.sources || {};
      const spec = sources[binding.sourceName];
      if (!spec) {
        throw new ValidationError(
          `unknown register source ${JSON.stringify(binding.sourceName)} for ${label}; defined sources: ${
            Object.keys(sources).join(', ') || 'none'
          }`
        );
      }
      return { cacheKey: 'named:' + binding.sourceName, label: `source ${JSON.stringify(binding.sourceName)}`, spec };
    }
    return {
      cacheKey: 'inline:' + canonicalJson(binding.sourceSpec),
      label: `inline source for ${label}`,
      spec: binding.sourceSpec,
    };
  }

  _sourceLoader(binding, label) {
    const { cacheKey, label: sourceLabel, spec } = this._sourceSpecFor(binding, label);
    let promise = this._sources.get(cacheKey);
    if (!promise) {
      promise = this._buildSourceLoader(spec, sourceLabel);
      this._sources.set(cacheKey, promise);
      promise.catch(() => {
        if (this._sources.get(cacheKey) === promise) this._sources.delete(cacheKey);
      });
    }
    return promise;
  }

  async _buildSourceLoader(spec, label) {
    const sourceOptions = {
      runtimeVersion: this.runtimeVersion,
      supportedSchemaMajors: this.supportedSchemaMajors,
      fetch: this.fetchImpl || undefined,
      storage: this._storageOption || undefined,
      offline: this.offline,
    };
    if (spec.kind === 'bundle') {
      const manifestUrl = resolveRegisterRelativeLocation(spec.manifest, this.locationUrl, `${label} manifest`);
      if (spec.base_url !== undefined) {
        sourceOptions.baseUrl = resolveRegisterRelativeLocation(
          spec.base_url,
          this.locationUrl,
          `${label} base_url`
        );
      }
      const digest = (await sha256Hex(`bundle:${manifestUrl}`)).slice(0, 16);
      sourceOptions.cacheScope = 'src:bundle:' + digest;
      return BundleLoader.fromUrl(manifestUrl, sourceOptions);
    }
    if (spec.kind === 'registry') {
      const indexUrl = resolveRegisterRelativeLocation(spec.index, this.locationUrl, `${label} index`);
      if (Array.isArray(spec.mirrors) && spec.mirrors.length > 0) {
        sourceOptions.mirrors = spec.mirrors.map((mirror) =>
          resolveRegisterRelativeLocation(mirror, this.locationUrl, `${label} mirror`)
        );
      }
      const digest = (await sha256Hex(`registry:${indexUrl}`)).slice(0, 16);
      sourceOptions.cacheScope = 'src:registry:' + digest;
      return RegistryLoader.fromUrl(indexUrl, sourceOptions);
    }
    throw new ValidationError(`${label} has unsupported source kind ${JSON.stringify(spec.kind)}`);
  }

  async _load(kind, key) {
    const binding = this._normalizeBinding(kind, key);
    const handles = this._handles[kind];
    if (handles.has(key)) return handles.get(key);
    const label = `${kind} key ${JSON.stringify(key)}`;
    const promise = (async () => {
      const source = await this._sourceLoader(binding, label);
      const options = binding.version !== undefined ? { version: binding.version } : {};
      if (kind === 'language') return source.loadLanguage(binding.id, options);
      if (kind === 'theme') return source.loadTheme(binding.id, options);
      return source.loadFormatting(binding.id, options);
    })();
    handles.set(key, promise);
    promise.catch(() => {
      if (handles.get(key) === promise) handles.delete(key);
    });
    return promise;
  }

  loadGrammar(key) {
    return this._load('language', key);
  }

  loadLanguage(key) {
    return this.loadGrammar(key);
  }

  loadTheme(key) {
    return this._load('theme', key);
  }

  loadFormatting(key) {
    return this._load('formatting', key);
  }

  describe() {
    const describeSection = (kind) => {
      const section = this._sectionFor(kind);
      const table = this.register[section] || {};
      const described = {};
      for (const key of Object.keys(table).sort()) {
        const binding = this._normalizeBinding(kind, key);
        described[key] = {
          id: binding.id,
          version: binding.version !== undefined ? binding.version : null,
          source: binding.sourceName !== null && binding.sourceName !== undefined ? binding.sourceName : 'inline',
        };
      }
      return described;
    };
    return {
      id: this.register.id !== undefined ? this.register.id : null,
      title: this.register.title !== undefined ? this.register.title : null,
      description: this.register.description !== undefined ? this.register.description : null,
      location: this.locationUrl || this.location || null,
      default_source: this.register.default_source !== undefined ? this.register.default_source : null,
      sources: Object.keys(this.register.sources || {})
        .sort()
        .map((name) => ({ name, kind: this.register.sources[name].kind })),
      grammars: describeSection('language'),
      themes: describeSection('theme'),
      formatting: describeSection('formatting'),
    };
  }
}

module.exports = {
  RegisterLoader,
  validateRegister,
  REGISTER_KIND,
};
