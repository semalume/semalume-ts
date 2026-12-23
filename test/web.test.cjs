'use strict';

// Browser/Worker wasm loading test: initializes the `pkg-web` (wasm-bindgen
// `--target web`) build the way a browser does — through `init()` — and
// checks it drives the same facade with the same results as the Node build.
const fs = require('fs');
const path = require('path');

const semalume = require('../index.js');
const root = path.resolve(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const grammar = read('build/artifacts/languages/json/json.parg.json');
const classification = read('build/artifacts/languages/json/json.smls.json');
const theme = read('build/artifacts/themes/example-flavor.smlt.json');
const vocabulary = read('grammars/vocabulary/semalume-vocabulary.json');

async function main() {
  const bytes = fs.readFileSync(path.resolve(__dirname, '../pkg-web/semalume_ts_bg.wasm'));
  const loaded = await semalume.init({ module_or_path: new WebAssembly.Module(bytes) });
  if (loaded !== semalume) throw new Error('init resolves the runtime facade');

  const runtime = new semalume.Runtime(grammar, classification);
  const stream = runtime.tokenize('{"a": 1}');
  if (stream.tokens.length !== 6 || stream.tokens[1].role !== 'entity.name.label') throw new Error('web target token parity');
  if (!stream.reconstructs('{"a": 1}')) throw new Error('web target reconstruction');
  if (!runtime.renderHtml('{"a": 1}', theme).startsWith('<span')) throw new Error('web target html');
  if (!runtime.renderPdf('{"a": 1}', theme, vocabulary).length) throw new Error('web target pdf');
  if (!semalume.Runtime.renderCss(theme, vocabulary).includes('.sl-keyword-constant')) throw new Error('web target css');
  const formatted = runtime.format('{"a":1}');
  if (formatted.formatted !== '{"a": 1}\n') throw new Error('web target format');
  if (!runtime.cst('{"a": 1}').complete) throw new Error('web target cst');

  // The ESM wrapper reuses the already-initialized module and is safe to
  // await from browser code without a bundler-specific loader.
  const web = await import('../web.mjs');
  const viaWrapper = await web.createRuntime(grammar, classification);
  if (viaWrapper.tokenize('{"a": 1}').tokens.length !== 6) throw new Error('web.mjs createRuntime');
  if ((await web.default.init()) !== web.default) throw new Error('web.mjs init idempotence');

  console.log('web wasm loading: all passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
