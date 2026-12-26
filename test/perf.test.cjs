'use strict';

// WASM size + startup/latency budget test. Budgets live in perf-budgets.json
// and this test is part of `npm test`, so a regression blocks CI. The wasm
// payload is built with the size-optimized [profile.release] in Cargo.toml
// (opt-level "z", fat LTO, single codegen unit, symbols stripped); the size
// and strip assertions below fail if that profile stops being applied.
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const workspace = path.resolve(root, '..');
const budgets = JSON.parse(fs.readFileSync(path.join(root, 'perf-budgets.json'), 'utf8'));

function fail(message) {
  throw new Error(message);
}

function now() {
  return Number(process.hrtime.bigint()) / 1e6;
}

// Unsigned LEB128 reader over a wasm byte stream; advances cursor.offset.
function readU32(bytes, cursor) {
  let value = 0;
  let shift = 0;
  for (;;) {
    const byte = bytes[cursor.offset];
    cursor.offset += 1;
    value |= (byte & 0x7f) << shift;
    if (!(byte & 0x80)) return value;
    shift += 7;
  }
}

// Custom sections are id 0 and start with their name; the "name" section
// carries symbol names (~hundreds of KiB) and must be stripped from the
// shipped payload by [profile.release] strip in Cargo.toml.
function customSectionNames(bytes) {
  const names = [];
  const cursor = { offset: 8 }; // magic + version
  while (cursor.offset < bytes.length) {
    const id = bytes[cursor.offset];
    cursor.offset += 1;
    const size = readU32(bytes, cursor);
    const end = cursor.offset + size;
    if (id === 0) {
      const nameLength = readU32(bytes, cursor);
      names.push(bytes.subarray(cursor.offset, cursor.offset + nameLength).toString('utf8'));
    }
    cursor.offset = end;
  }
  return names;
}

async function main() {
  // 1. wasm binary size + strip check (nodejs and web builds ship the same payload).
  for (const target of ['pkg', 'pkg-web']) {
    const wasm = path.join(root, target, 'semalume_ts_bg.wasm');
    if (!fs.existsSync(wasm)) fail(`missing ${target} wasm build (run npm run build:wasm)`);
    const bytes = fs.readFileSync(wasm);
    if (bytes.length > budgets.wasm_bytes) {
      fail(`${target} wasm ${bytes.length} bytes exceeds budget ${budgets.wasm_bytes}`);
    }
    if (customSectionNames(bytes).includes('name')) {
      fail(`${target} wasm is not stripped (contains the "name" custom section); ` +
        'check [profile.release] strip in Cargo.toml');
    }
  }

  // 2. cold startup: compiling the wasm module is the dominant init cost.
  const bytes = fs.readFileSync(path.join(root, 'pkg-web', 'semalume_ts_bg.wasm'));
  const compileStart = now();
  const module = new WebAssembly.Module(bytes);
  const compileMs = now() - compileStart;
  if (compileMs > budgets.cold_wasm_compile_ms) {
    fail(`cold wasm compile ${compileMs.toFixed(1)}ms exceeds budget ${budgets.cold_wasm_compile_ms}ms`);
  }

  // 3. first-tokenize (cold) and steady-state tokenize latency.
  const semalume = require('../index.js');
  await semalume.init({ module_or_path: module });
  const grammar = fs.readFileSync(
    path.join(workspace, 'build/artifacts/languages/json/json.parg.json'), 'utf8');
  const classification = fs.readFileSync(
    path.join(workspace, 'build/artifacts/languages/json/json.smls.json'), 'utf8');
  const input = fs.readFileSync(
    path.join(workspace, 'grammars/benchmarks/json-large.json'), 'utf8');
  const runtime = new semalume.Runtime(grammar, classification);

  const firstStart = now();
  const first = runtime.tokenize(input);
  const firstMs = now() - firstStart;
  if (!first.tokens.length) fail('first tokenize produced no tokens');
  if (firstMs > budgets.first_tokenize_ms) {
    fail(`first tokenize ${firstMs.toFixed(1)}ms exceeds budget ${budgets.first_tokenize_ms}ms`);
  }

  const warmRuns = 5;
  const warmStart = now();
  for (let i = 0; i < warmRuns; i += 1) runtime.tokenize(input);
  const warmMs = (now() - warmStart) / warmRuns;
  if (warmMs > budgets.warm_tokenize_ms) {
    fail(`warm tokenize ${warmMs.toFixed(1)}ms exceeds budget ${budgets.warm_tokenize_ms}ms`);
  }

  console.log(
    `ts perf budgets ok: wasm=${bytes.length}B ` +
    `coldCompile=${compileMs.toFixed(1)}ms firstTokenize=${firstMs.toFixed(1)}ms ` +
    `warmTokenize=${warmMs.toFixed(1)}ms (${input.length}B input)`);
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
