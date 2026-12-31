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

  // Adapter path over the web wasm target (same API the browser playground uses).
  for (const name of [
    'codeToHtml',
    'codeToTokens',
    'createHighlighter',
    'createFenceStream',
    'parseFences',
    'prismHighlight',
    'markdownItPlugin',
    'remarkSemalume',
    'rehypeSemalume',
    'astroSemalume',
    'createCancellationToken',
  ]) {
    if (typeof web[name] !== 'function') throw new Error(`web.mjs missing adapter export ${name}`);
  }
  const highlighter = new web.SemalumeHighlighter({
    runtime: new semalume.Runtime(grammar, classification),
    theme,
    vocabulary,
  });
  const adapterInput = '{"a": [1, true]}';
  const adapterTokens = highlighter.codeToTokensSync(adapterInput, { lang: 'json' });
  if (adapterTokens.lang !== 'json' || adapterTokens.flatTokens.length !== 11) {
    throw new Error('web adapter token count');
  }
  if (!adapterTokens.flatTokens.some((token) => token.role === 'keyword.constant' && token.color)) {
    throw new Error('web adapter token roles');
  }
  const adapterHtml = highlighter.codeToHtmlSync(adapterInput, { lang: 'json' });
  if (!adapterHtml.startsWith('<pre class="shiki sl-theme-')) throw new Error('web adapter html');
  const asyncHtml = await web.codeToHtml(adapterInput, {
    runtime: new semalume.Runtime(grammar, classification),
    theme,
    vocabulary,
    lang: 'json',
  });
  if (asyncHtml !== adapterHtml) throw new Error('web adapter async/sync parity');

  const fenceMark = String.fromCharCode(96, 96, 96);
  const markdown = fenceMark + 'json\n{"a": 1}\n' + fenceMark + '\n';
  const fenceStream = web.createFenceStream({ highlighter });
  for (let index = 0; index < markdown.length; index += 4) {
    fenceStream.push(markdown.slice(index, index + 4));
  }
  fenceStream.end();
  const fence = fenceStream.result().fences[0];
  if (!fence || fence.code !== '{"a": 1}\n' || fence.language !== 'json') {
    throw new Error('web adapter streaming fence');
  }
  const fenceFull = highlighter.codeToTokensSync(fence.code, { lang: 'json' });
  if (JSON.stringify(fence.lines) !== JSON.stringify(fenceFull.tokens)) {
    throw new Error('web adapter streaming token parity');
  }
  if (fence.html !== highlighter.codeToHtmlSync(fence.code, { lang: 'json' })) {
    throw new Error('web adapter streaming html parity');
  }
  const cancelToken = web.createCancellationToken();
  let cancelStream;
  let cancelUpdates = 0;
  cancelStream = web.createFenceStream({
    highlighter,
    token: cancelToken,
    onEvent(event) {
      if (event.type === 'fence-update') {
        cancelUpdates += 1;
        cancelStream.cancel('web stop');
      }
    },
  });
  cancelStream.push(fenceMark + 'json\n{"a": ');
  cancelStream.push('1}\n');
  if (!cancelStream.cancelled || cancelUpdates !== 1 || cancelStream.push('more').length !== 0) {
    throw new Error('web adapter cancellation');
  }
  const cancelledFull = highlighter.codeToTokensSync(cancelStream.result().fences[0].code, { lang: 'json' });
  if (JSON.stringify(cancelStream.result().fences[0].lines) !== JSON.stringify(cancelledFull.tokens)) {
    throw new Error('web adapter cancelled snapshot parity');
  }
  const prismHtml = web.prismHighlight(adapterInput, 'json', { highlighter });
  if (!prismHtml.includes('<span class="token boolean">true</span>')) {
    throw new Error('web adapter prism');
  }

  console.log('web wasm loading: all passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
