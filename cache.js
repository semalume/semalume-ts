'use strict';

// Storage backends and versioned cache for the browser/Node bundle loader.
//
// All storage implementations expose the same asynchronous string key/value
// interface:
//   get(key) -> Promise<string | null>
//   set(key, value) -> Promise<void>
//   delete(key) -> Promise<void>
//   keys() -> Promise<string[]>
//
// VersionedCache namespaces every key under the bundle identity
// (bundle_version + manifest checksum) and discards the previous bundle's
// entries whenever a new bundle_version or checksum is observed. An optional
// scope isolates the active-bundle pointer per source so several sources can
// share one storage without invalidating each other.

const { isNodeRuntime } = require('./canonical.js');

const NAMESPACE_PREFIX = 'semalume:bundle:';
const ACTIVE_KEY = 'semalume:active-bundle';

class MemoryStorage {
  constructor(initial) {
    this._map = new Map();
    if (initial) {
      for (const [key, value] of Object.entries(initial)) this._map.set(key, value);
    }
  }

  async get(key) {
    return this._map.has(key) ? this._map.get(key) : null;
  }

  async set(key, value) {
    this._map.set(key, String(value));
  }

  async delete(key) {
    this._map.delete(key);
  }

  async keys() {
    return Array.from(this._map.keys());
  }

  async clear() {
    this._map.clear();
  }

  snapshot() {
    return Object.fromEntries(this._map.entries());
  }
}

// Filesystem cache for Node. Each entry is one JSON file named after the
// SHA-256 of its key; writes are temp-file + rename so readers never observe a
// partial file.
class FileStorage {
  constructor(root) {
    if (!root) throw new TypeError('FileStorage requires a root directory');
    this.root = root;
    this._fs = null;
    this._path = null;
    this._crypto = null;
  }

  _modules() {
    if (!this._fs) {
      this._fs = require('node:fs');
      this._path = require('node:path');
      this._crypto = require('node:crypto');
    }
    return { fs: this._fs, path: this._path, crypto: this._crypto };
  }

  _file(key) {
    const { path, crypto } = this._modules();
    const hex = crypto.createHash('sha256').update(String(key)).digest('hex');
    return path.join(this.root, hex + '.json');
  }

  async get(key) {
    const { fs } = this._modules();
    try {
      const raw = fs.readFileSync(this._file(key), 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || parsed.key !== String(key)) return null;
      return typeof parsed.value === 'string' ? parsed.value : null;
    } catch (error) {
      if (error && (error.code === 'ENOENT' || error.name === 'SyntaxError')) return null;
      throw error;
    }
  }

  async set(key, value) {
    const { fs, path } = this._modules();
    fs.mkdirSync(this.root, { recursive: true });
    const target = this._file(key);
    const temp = path.join(this.root, '.' + path.basename(target) + '.' + process.pid + '.tmp');
    fs.writeFileSync(temp, JSON.stringify({ key: String(key), value: String(value) }));
    fs.renameSync(temp, target);
  }

  async delete(key) {
    const { fs } = this._modules();
    try {
      fs.unlinkSync(this._file(key));
    } catch (error) {
      if (!error || error.code !== 'ENOENT') throw error;
    }
  }

  async keys() {
    const { fs, path } = this._modules();
    let names;
    try {
      names = fs.readdirSync(this.root);
    } catch (error) {
      if (error && error.code === 'ENOENT') return [];
      throw error;
    }
    const keys = [];
    for (const name of names) {
      if (!name.endsWith('.json') || name.startsWith('.')) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(this.root, name), 'utf8'));
        if (parsed && typeof parsed.key === 'string') keys.push(parsed.key);
      } catch (_error) {
        // Ignore unreadable/corrupt cache files; verify-on-load will refetch.
      }
    }
    return keys;
  }
}

class IndexedDBStorage {
  constructor(options = {}) {
    this.dbName = options.dbName || 'semalume-cache';
    this.storeName = options.storeName || 'entries';
    this._dbPromise = null;
  }

  _open() {
    if (this._dbPromise) return this._dbPromise;
    const idb = typeof indexedDB !== 'undefined' ? indexedDB : globalThis.indexedDB;
    if (!idb) return Promise.reject(new Error('IndexedDB is not available'));
    this._dbPromise = new Promise((resolve, reject) => {
      const request = idb.open(this.dbName, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(this.storeName)) {
          db.createObjectStore(this.storeName);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('failed to open IndexedDB'));
    });
    return this._dbPromise;
  }

  async _run(mode, operation) {
    const db = await this._open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(this.storeName, mode);
      const store = transaction.objectStore(this.storeName);
      let result;
      const request = operation(store);
      if (request) {
        request.onsuccess = () => {
          result = request.result;
        };
        request.onerror = () => reject(request.error || new Error('IndexedDB request failed'));
      }
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = () => reject(transaction.error || new Error('IndexedDB transaction failed'));
      transaction.onabort = () => reject(transaction.error || new Error('IndexedDB transaction aborted'));
    });
  }

  async get(key) {
    const value = await this._run('readonly', (store) => store.get(key));
    return typeof value === 'string' ? value : null;
  }

  async set(key, value) {
    await this._run('readwrite', (store) => store.put(String(value), key));
  }

  async delete(key) {
    await this._run('readwrite', (store) => store.delete(key));
  }

  async keys() {
    const keys = await this._run('readonly', (store) => store.getAllKeys());
    return (keys || []).map(String);
  }
}

class CacheStorageStorage {
  constructor(cacheName = 'semalume-cache') {
    this.cacheName = cacheName;
  }

  _cacheStorage() {
    const storage = typeof caches !== 'undefined' ? caches : globalThis.caches;
    if (!storage) throw new Error('Cache Storage is not available');
    return storage;
  }

  async _cache() {
    return this._cacheStorage().open(this.cacheName);
  }

  _url(key) {
    return 'https://semalume.invalid/__semalume_cache__/' + encodeURIComponent(String(key));
  }

  async get(key) {
    const cache = await this._cache();
    const response = await cache.match(this._url(key));
    return response ? await response.text() : null;
  }

  async set(key, value) {
    const cache = await this._cache();
    await cache.put(this._url(key), new Response(String(value)));
  }

  async delete(key) {
    const cache = await this._cache();
    return cache.delete(this._url(key));
  }

  async keys() {
    const cache = await this._cache();
    const requests = await cache.keys();
    return requests.map((request) => {
      const path = new URL(request.url).pathname;
      return decodeURIComponent(path.replace('/__semalume_cache__/', ''));
    });
  }
}

class LocalStorageStorage {
  constructor(storage) {
    this.storage = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    if (!this.storage) throw new Error('localStorage is not available');
  }

  async get(key) {
    const value = this.storage.getItem(key);
    return value === null || value === undefined ? null : value;
  }

  async set(key, value) {
    this.storage.setItem(key, String(value));
  }

  async delete(key) {
    this.storage.removeItem(key);
  }

  async keys() {
    const keys = [];
    for (let index = 0; index < this.storage.length; index += 1) {
      const key = this.storage.key(index);
      if (key !== null && key !== undefined) keys.push(key);
    }
    return keys;
  }
}

// Picks the best available browser store: IndexedDB, then Cache Storage, then
// localStorage, then an in-memory map.
function createBrowserStorage(options = {}) {
  const hasIndexedDb = typeof indexedDB !== 'undefined' || typeof globalThis.indexedDB !== 'undefined';
  if (hasIndexedDb) return new IndexedDBStorage(options);
  const hasCaches = typeof caches !== 'undefined' || typeof globalThis.caches !== 'undefined';
  if (hasCaches) return new CacheStorageStorage(options.cacheName);
  const hasLocal = typeof localStorage !== 'undefined';
  if (hasLocal) return new LocalStorageStorage();
  return new MemoryStorage();
}

// In Node the default is a non-persistent in-memory store: loading never
// writes to the filesystem unless the caller injects FileStorage explicitly.
function createDefaultStorage(options = {}) {
  if (isNodeRuntime()) return new MemoryStorage();
  return createBrowserStorage(options);
}

function bundleNamespace(bundleVersion, checksum) {
  const digest = String(checksum || '').replace(/^sha256:/, '');
  return NAMESPACE_PREFIX + String(bundleVersion) + ':' + digest;
}

class VersionedCache {
  constructor(storage, identity, options = {}) {
    if (!identity || !identity.bundle_version || !identity.checksum) {
      throw new TypeError('VersionedCache requires bundle_version and checksum');
    }
    this.storage = storage || new MemoryStorage();
    this.bundleVersion = identity.bundle_version;
    this.checksum = identity.checksum;
    this.namespace = bundleNamespace(identity.bundle_version, identity.checksum);
    this.scope = options.scope ? String(options.scope) : null;
    this.activeKey = this.scope ? ACTIVE_KEY + ':' + this.scope : ACTIVE_KEY;
    this._prepared = null;
  }

  _storage() {
    return this.storage;
  }

  async prepare() {
    if (this._prepared) return this._prepared;
    if (this._preparing) return this._preparing;
    this._preparing = (async () => {
      const storage = this._storage();
      const invalidated = [];
      let previous = null;
      const activeRaw = await storage.get(this.activeKey);
      if (activeRaw) {
        try {
          previous = JSON.parse(activeRaw);
        } catch (_error) {
          previous = null;
        }
      }
      const previousNamespace = previous && previous.namespace ? previous.namespace : null;
      if (previousNamespace && previousNamespace !== this.namespace) {
        const oldPrefix = previousNamespace + ':';
        const keys = typeof storage.keys === 'function' ? await storage.keys() : [];
        for (const key of keys) {
          if (key.startsWith(oldPrefix)) {
            await storage.delete(key);
            invalidated.push(key);
          }
        }
      }
      await storage.set(
        this.activeKey,
        JSON.stringify({
          bundle_version: this.bundleVersion,
          checksum: this.checksum,
          namespace: this.namespace,
        })
      );
      this._prepared = { invalidated, previousNamespace, namespace: this.namespace };
      this._preparing = null;
      return this._prepared;
    })();
    try {
      return await this._preparing;
    } catch (error) {
      this._preparing = null;
      throw error;
    }
  }

  key(subkey) {
    return this.namespace + ':' + subkey;
  }

  async get(subkey) {
    await this.prepare();
    const value = await this._storage().get(this.key(subkey));
    return value === null || value === undefined ? null : value;
  }

  async set(subkey, value) {
    await this.prepare();
    await this._storage().set(this.key(subkey), value);
  }

  async delete(subkey) {
    await this.prepare();
    await this._storage().delete(this.key(subkey));
  }

  async keys() {
    await this.prepare();
    const prefix = this.namespace + ':';
    const keys = await this._storage().keys();
    return keys.filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length));
  }
}

module.exports = {
  MemoryStorage,
  FileStorage,
  IndexedDBStorage,
  CacheStorageStorage,
  LocalStorageStorage,
  createBrowserStorage,
  createDefaultStorage,
  VersionedCache,
  bundleNamespace,
  NAMESPACE_PREFIX,
  ACTIVE_KEY,
};
