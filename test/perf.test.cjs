'use strict';

// WASM size + startup/latency budget test, plus adapter payload and startup
// budgets. Budgets live in perf-budgets.json and this test is part of
// `npm test`, so a regression blocks CI. The wasm payload is built with the
// size-optimized [profile.release] in Cargo.toml (opt-level "z", fat LTO,
// single codegen unit, symbols stripped); the size and strip assertions below
// fail if that profile stops being applied. The adapter budget covers the
// browser/docs adapter modules and asserts they have no npm dependencies.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const root = path.resolve(__dirname, '..');
const workspace = path.resolve(root, '..');
const budgets = JSON.parse(fs.readFileSync(path.join(root, 'perf-budgets.json'), 'utf8'));
const adapterFiles = ['highlighter.js', 'shiki.js', 'streaming.js', 'markdown.js', 'markdown-it.js', 'astro.js', 'prism.js'];

function fail(message) {
  throw new Error(message);
}

function budget(name) {
  const value = budgets[name];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail(`perf-budgets.json is missing numeric budget ${JSON.stringify(name)}`);
  }
  return value;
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
  // 1. wasm binary size + strip + gzip checks (nodejs and web builds ship the same payload).
  const wasmBudget = budget('wasm_bytes');
  const wasmGzipBudget = budget('wasm_gzip_bytes');
  let wasmRaw = 0;
  let wasmGzip = 0;
  for (const target of ['pkg', 'pkg-web']) {
    const wasm = path.join(root, target, 'semalume_ts_bg.wasm');
    if (!fs.existsSync(wasm)) fail(`missing ${target} wasm build (run npm run build:wasm)`);
    const bytes = fs.readFileSync(wasm);
    wasmRaw = bytes.length;
    if (bytes.length > wasmBudget) {
      fail(`${target} wasm ${bytes.length} bytes exceeds budget ${wasmBudget}`);
    }
    if (customSectionNames(bytes).includes('name')) {
      fail(`${target} wasm is not stripped (contains the "name" custom section); ` +
        'check [profile.release] strip in Cargo.toml');
    }
    wasmGzip = zlib.gzipSync(bytes).length;
    if (wasmGzip > wasmGzipBudget) {
      fail(`${target} wasm gzip ${wasmGzip} bytes exceeds budget ${wasmGzipBudget}`);
    }
  }

  // 2. cold startup: compiling the wasm module is the dominant init cost.
  const bytes = fs.readFileSync(path.join(root, 'pkg-web', 'semalume_ts_bg.wasm'));
  const compileStart = now();
  const module = new WebAssembly.Module(bytes);
  const compileMs = now() - compileStart;
  const compileBudget = budget('cold_wasm_compile_ms');
  if (compileMs > compileBudget) {
    fail(`cold wasm compile ${compileMs.toFixed(1)}ms exceeds budget ${compileBudget}ms`);
  }

  // 3. first-tokenize (cold) and steady-state tokenize latency.
  const semalume = require('../index.js');
  await semalume.init({ module_or_path: module });
  const grammar = fs.readFileSync(
    path.join(workspace, 'build/artifacts/languages/json/json.parg.json'), 'utf8');
  const classification = fs.readFileSync(
    path.join(workspace, 'build/artifacts/languages/json/json.smls.json'), 'utf8');
  const theme = fs.readFileSync(
    path.join(workspace, 'build/artifacts/themes/base16.dark.smlt.json'), 'utf8');
  const vocabulary = fs.readFileSync(
    path.join(workspace, 'grammars/vocabulary/semalume-vocabulary.json'), 'utf8');
  const input = fs.readFileSync(
    path.join(workspace, 'grammars/benchmarks/json-large.json'), 'utf8');
  const runtime = new semalume.Runtime(grammar, classification);

  const firstStart = now();
  const first = runtime.tokenize(input);
  const firstMs = now() - firstStart;
  if (!first.tokens.length) fail('first tokenize produced no tokens');
  const firstBudget = budget('first_tokenize_ms');
  if (firstMs > firstBudget) {
    fail(`first tokenize ${firstMs.toFixed(1)}ms exceeds budget ${firstBudget}ms`);
  }

  const warmRuns = 5;
  const warmStart = now();
  for (let i = 0; i < warmRuns; i += 1) runtime.tokenize(input);
  const warmMs = (now() - warmStart) / warmRuns;
  const warmBudget = budget('warm_tokenize_ms');
  if (warmMs > warmBudget) {
    fail(`warm tokenize ${warmMs.toFixed(1)}ms exceeds budget ${warmBudget}ms`);
  }

  // 4. adapter JS payload size + no external npm dependencies.
  const adapterBytesBudget = budget('adapter_js_bytes');
  const adapterGzipBudget = budget('adapter_js_gzip_bytes');
  let adapterRaw = 0;
  let adapterGzip = 0;
  for (const file of adapterFiles) {
    const filePath = path.join(root, file);
    if (!fs.existsSync(filePath)) fail(`missing adapter module ${file}`);
    const source = fs.readFileSync(filePath);
    adapterRaw += source.length;
    adapterGzip += zlib.gzipSync(source).length;
    const text = source.toString('utf8');
    const code = text
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    const requirePattern = /require\(\s*['"]([^'"]+)['"]\s*\)/g;
    let match;
    while ((match = requirePattern.exec(code)) !== null) {
      const specifier = match[1];
      if (!specifier.startsWith('.')) {
        fail(`${file} requires external module ${JSON.stringify(specifier)}; adapters must stay dependency-free`);
      }
    }
  }
  if (adapterRaw > adapterBytesBudget) {
    fail(`adapter JS ${adapterRaw} bytes exceeds budget ${adapterBytesBudget}`);
  }
  if (adapterGzip > adapterGzipBudget) {
    fail(`adapter JS gzip ${adapterGzip} bytes exceeds budget ${adapterGzipBudget}`);
  }

  // 5. adapter startup: first and warm codeToHtmlSync through the highlighter.
  const highlighter = new semalume.SemalumeHighlighter({ runtime, theme, vocabulary });
  const smallInput = '{"a": [1, true], "b": "hello"}';
  const adapterFirstStart = now();
  const adapterFirstHtml = highlighter.codeToHtmlSync(smallInput, { lang: 'json' });
  const adapterFirstMs = now() - adapterFirstStart;
  if (!adapterFirstHtml.startsWith('<pre class="shiki')) fail('adapter first highlight produced no HTML');
  const adapterFirstBudget = budget('adapter_first_highlight_ms');
  if (adapterFirstMs > adapterFirstBudget) {
    fail(`adapter first highlight ${adapterFirstMs.toFixed(1)}ms exceeds budget ${adapterFirstBudget}ms`);
  }
  const adapterWarmRuns = 20;
  const adapterWarmStart = now();
  for (let i = 0; i < adapterWarmRuns; i += 1) {
    if (highlighter.codeToHtmlSync(smallInput, { lang: 'json' }) !== adapterFirstHtml) {
      fail('adapter codeToHtmlSync is not deterministic');
    }
  }
  const adapterWarmMs = (now() - adapterWarmStart) / adapterWarmRuns;
  const adapterWarmBudget = budget('adapter_warm_highlight_ms');
  if (adapterWarmMs > adapterWarmBudget) {
    fail(`adapter warm highlight ${adapterWarmMs.toFixed(1)}ms exceeds budget ${adapterWarmBudget}ms`);
  }

  // 6. streaming fence update cost (the wrapper re-tokenizes committed prefixes).
  const fenceCode = JSON.stringify({ a: [1, true, null], b: 'hello world', c: { d: 1 } }, null, 2) + '\n';
  const fenceMarkdown = '```json\n' + fenceCode + '```\n';
  const chunks = [];
  for (let index = 0; index < fenceMarkdown.length; index += 12) {
    chunks.push(fenceMarkdown.slice(index, index + 12));
  }
  const stream = semalume.createFenceStream({ highlighter });
  const streamStart = now();
  for (const chunk of chunks) stream.push(chunk);
  stream.end();
  const streamMs = now() - streamStart;
  const streamPerChunkMs = streamMs / chunks.length;
  const streamFence = stream.result().fences[0];
  if (!streamFence || streamFence.code !== fenceCode) fail('streaming fence did not capture the code block');
  const streamFull = highlighter.codeToTokensSync(fenceCode, { lang: 'json' });
  if (JSON.stringify(streamFence.lines) !== JSON.stringify(streamFull.tokens)) {
    fail('streaming fence tokens are not identical to full tokenization');
  }
  const streamChunkBudget = budget('adapter_stream_chunk_ms');
  if (streamPerChunkMs > streamChunkBudget) {
    fail(`streaming fence ${streamPerChunkMs.toFixed(1)}ms/chunk exceeds budget ${streamChunkBudget}ms`);
  }

  console.log(
    `ts perf budgets ok: wasm=${wasmRaw}B wasmGzip=${wasmGzip}B ` +
    `coldCompile=${compileMs.toFixed(1)}ms firstTokenize=${firstMs.toFixed(1)}ms ` +
    `warmTokenize=${warmMs.toFixed(1)}ms (${input.length}B input) ` +
    `adapterJs=${adapterRaw}B adapterJsGzip=${adapterGzip}B ` +
    `adapterFirst=${adapterFirstMs.toFixed(1)}ms adapterWarm=${adapterWarmMs.toFixed(2)}ms ` +
    `streamChunk=${streamPerChunkMs.toFixed(2)}ms`
  );
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
