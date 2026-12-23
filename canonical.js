'use strict';

// Canonical JSON (SML 9 clause 10): keys sorted by Unicode code point, no
// insignificant whitespace, raw UTF-8 strings (lone surrogates rejected),
// integers within the IEEE-754 safe range only (no floats); and SHA-256
// helpers shared by the Node (node:crypto) and browser (Web Crypto) code
// paths. Shared golden vectors: grammars/conformance/canonical-json.json.

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');

function isNodeRuntime() {
  return typeof process !== 'undefined' && !!(process.versions && process.versions.node);
}

function canonicalString(value) {
  let out = '"';
  for (const ch of value) {
    const code = ch.codePointAt(0);
    switch (ch) {
      case '"':
        out += '\\"';
        break;
      case '\\':
        out += '\\\\';
        break;
      case '\b':
        out += '\\b';
        break;
      case '\f':
        out += '\\f';
        break;
      case '\n':
        out += '\\n';
        break;
      case '\r':
        out += '\\r';
        break;
      case '\t':
        out += '\\t';
        break;
      default:
        if (code < 0x20) {
          out += '\\u' + code.toString(16).padStart(4, '0');
        } else if (code >= 0xd800 && code <= 0xdfff) {
          throw new TypeError('canonical JSON strings must be valid Unicode scalar values');
        } else {
          out += ch;
        }
    }
  }
  return out + '"';
}

function compareCodePoints(left, right) {
  const leftPoints = Array.from(left, (ch) => ch.codePointAt(0));
  const rightPoints = Array.from(right, (ch) => ch.codePointAt(0));
  const length = Math.min(leftPoints.length, rightPoints.length);
  for (let index = 0; index < length; index += 1) {
    if (leftPoints[index] !== rightPoints[index]) return leftPoints[index] - rightPoints[index];
  }
  return leftPoints.length - rightPoints.length;
}

function canonicalJson(value) {
  if (value === null) return 'null';
  const kind = typeof value;
  if (kind === 'boolean') return value ? 'true' : 'false';
  if (kind === 'number') {
    if (!Number.isFinite(value) || !Number.isInteger(value)) {
      throw new TypeError('canonical JSON does not permit non-integer numbers');
    }
    if (!Number.isSafeInteger(value)) {
      throw new TypeError('canonical JSON requires integers within the safe range');
    }
    return String(value);
  }
  if (kind === 'string') return canonicalString(value);
  if (Array.isArray(value)) {
    return '[' + value.map((item) => canonicalJson(item)).join(',') + ']';
  }
  if (kind === 'object') {
    const keys = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort(compareCodePoints);
    return '{' + keys.map((key) => canonicalString(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  }
  throw new TypeError('unsupported value in canonical JSON: ' + kind);
}

function toBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer && Buffer.isBuffer(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (typeof value === 'string') return encoder.encode(value);
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  throw new TypeError('expected a string, Uint8Array, Buffer, or ArrayBuffer');
}

function bytesToText(bytes) {
  return decoder.decode(toBytes(bytes));
}

function utf8Bytes(text) {
  return encoder.encode(String(text));
}

async function sha256Hex(value) {
  const bytes = toBytes(value);
  if (isNodeRuntime()) {
    const { createHash } = require('node:crypto');
    return createHash('sha256').update(bytes).digest('hex');
  }
  if (typeof globalThis.crypto === 'undefined' || !globalThis.crypto.subtle) {
    throw new Error('SHA-256 is not available: neither node:crypto nor Web Crypto subtle');
  }
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  const view = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < view.length; i += 1) {
    hex += view[i].toString(16).padStart(2, '0');
  }
  return hex;
}

async function sha256Prefixed(value) {
  return 'sha256:' + (await sha256Hex(value));
}

function isSha256(value) {
  return typeof value === 'string' && /^sha256:[0-9a-f]{64}$/.test(value);
}

module.exports = {
  canonicalJson,
  canonicalString,
  bytesToText,
  utf8Bytes,
  toBytes,
  sha256Hex,
  sha256Prefixed,
  isSha256,
  isNodeRuntime,
};
