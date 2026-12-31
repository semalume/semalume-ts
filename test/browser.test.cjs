'use strict';

// Real browser coverage: serves the pkg-web ESM wasm bundle over HTTP and
// drives it in headless Chrome, exercising tokenize, format, explain, and
// renderHtml without Node's CommonJS facade.
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const workspace = path.resolve(__dirname, '../..');
const root = workspace;

const browserCandidates = [
  process.env.CHROME_BIN,
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
].filter(Boolean);
const browser = browserCandidates.find((candidate) => fs.existsSync(candidate));
if (!browser) {
  if (process.env.CI) throw new Error('no Chrome/Chromium binary available for browser test');
  console.log('browser wasm loading: skipped (no Chrome/Chromium binary)');
  process.exit(0);
}

const page = `<!doctype html>
<meta charset="utf-8">
<body>
<script type="module">
import init, * as wasm from '/semalume-ts/pkg-web/semalume_ts.js';
const Runtime = wasm.Runtime;
const renderCss = wasm.renderCss;
const read = async (url) => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(\`fetch \${url}: \${response.status}\`);
  return response.text();
};
try {
  await init();
  const grammar = await read('/build/artifacts/languages/json/json.parg.json');
  const classification = await read('/build/artifacts/languages/json/json.smls.json');
  const theme = await read('/build/artifacts/themes/example-flavor.smlt.json');
  const vocabulary = await read('/grammars/vocabulary/semalume-vocabulary.json');
  const formatModel = await read('/build/artifacts/formatting/json.smlf.json');
  const runtime = new Runtime(grammar, classification);
  const tokenized = JSON.parse(runtime.tokenizeJson('{"a": 1}'));
  if (tokenized.tokens.length !== 6 || tokenized.tokens[1].role !== 'entity.name.label') {
    throw new Error('browser tokenize parity');
  }
  const formatted = JSON.parse(runtime.formatJson('{"a":1}', formatModel, 'full'));
  if (formatted.formatted !== '{"a": 1}\\n') throw new Error('browser format parity');
  const explained = JSON.parse(runtime.explainJson('{"a": 1}', 1, theme, vocabulary));
  if (explained.kind !== 'semalume.explain') throw new Error('browser explain kind');
  if (!runtime.renderHtml('{"a": 1}', theme).startsWith('<span')) throw new Error('browser renderHtml');
  if (!renderCss(theme, vocabulary).includes('.sl-keyword-constant')) throw new Error('browser renderCss');

  // Adapter path in the browser: load the package's CommonJS modules over
  // HTTP with a small require shim (bundlers do this themselves) and run
  // them against the same pkg-web wasm module.
  const packageFiles = [
    'version.js', 'canonical.js', 'cache.js', 'bundle.js', 'registry.js',
    'register.js', 'worker.js', 'editor.js', 'highlighter.js', 'streaming.js',
    'markdown.js', 'prism.js', 'shiki.js', 'index.js',
  ];
  const sources = new Map();
  const modules = new Map();
  await Promise.all(packageFiles.map(async (name) => {
    const response = await fetch('/semalume-ts/' + name);
    if (!response.ok) throw new Error('fetch ' + name + ': ' + response.status);
    sources.set(name, await response.text());
  }));
  const resolveLocal = (from, spec) => {
    const parts = from.split('/');
    parts.pop();
    for (const piece of spec.split('/')) {
      if (piece === '' || piece === '.') continue;
      if (piece === '..') parts.pop();
      else parts.push(piece);
    }
    return parts.join('/');
  };
  const requireFrom = (from, spec) => {
    if (spec === './pkg/semalume_ts.js') return wasm;
    if (spec.charAt(0) === '.') {
      const target = resolveLocal(from, spec);
      if (!modules.has(target)) throw new Error('module not preloaded: ' + target + ' from ' + from);
      return modules.get(target).exports;
    }
    throw new Error('unsupported require ' + spec + ' from ' + from);
  };
  for (const name of packageFiles) {
    const module = { exports: {} };
    modules.set(name, module);
    new Function('require', 'module', 'exports', sources.get(name))(
      function (spec) { return requireFrom(name, spec); },
      module,
      module.exports
    );
  }
  const semalume = modules.get('index.js').exports;
  const browserRuntime = new semalume.Runtime(grammar, classification);
  if (browserRuntime.language !== 'json') throw new Error('browser Runtime.language');
  const browserHighlighter = new semalume.SemalumeHighlighter({
    runtime: browserRuntime,
    theme,
    vocabulary,
  });
  const adapterInput = '{"a": [1, true]}';
  const adapterResult = browserHighlighter.codeToTokensSync(adapterInput, { lang: 'json' });
  if (adapterResult.lang !== 'json' || adapterResult.flatTokens.length !== 11) {
    throw new Error('browser adapter token count');
  }
  if (!adapterResult.flatTokens.some((token) => token.role === 'keyword.constant' && token.color)) {
    throw new Error('browser adapter token roles');
  }
  for (const token of adapterResult.flatTokens) {
    if (adapterInput.slice(token.offset, token.offset + token.content.length) !== token.content) {
      throw new Error('browser adapter token offsets');
    }
  }
  const adapterHtml = browserHighlighter.codeToHtmlSync(adapterInput, { lang: 'json' });
  if (!adapterHtml.startsWith('<pre class="shiki sl-theme-')) {
    throw new Error('browser adapter html root');
  }
  if (!adapterHtml.includes('<span class="sl-keyword-constant" style="color:')) {
    throw new Error('browser adapter html token');
  }
  if (browserHighlighter.codeToHtmlSync(adapterInput, { lang: 'json' }) !== adapterHtml) {
    throw new Error('browser adapter deterministic html');
  }
  const fenceMark = String.fromCharCode(96, 96, 96);
  const markdown = fenceMark + 'json\\n{"a": 1}\\n' + fenceMark + '\\n';
  const fenceStream = semalume.createFenceStream({ highlighter: browserHighlighter });
  for (let index = 0; index < markdown.length; index += 5) {
    fenceStream.push(markdown.slice(index, index + 5));
  }
  fenceStream.end();
  const streamedFence = fenceStream.result().fences[0];
  if (!streamedFence || streamedFence.language !== 'json' || streamedFence.code !== '{"a": 1}\\n') {
    throw new Error('browser streaming fence');
  }
  const streamedFull = browserHighlighter.codeToTokensSync(streamedFence.code, { lang: 'json' });
  if (JSON.stringify(streamedFence.lines) !== JSON.stringify(streamedFull.tokens)) {
    throw new Error('browser streaming token parity');
  }
  if (streamedFence.html !== browserHighlighter.codeToHtmlSync(streamedFence.code, { lang: 'json' })) {
    throw new Error('browser streaming html parity');
  }
  const cancelToken = semalume.createCancellationToken();
  let cancelUpdates = 0;
  let cancelStream;
  cancelStream = semalume.createFenceStream({
    highlighter: browserHighlighter,
    token: cancelToken,
    onEvent(event) {
      if (event.type === 'fence-update') {
        cancelUpdates += 1;
        cancelStream.cancel('browser stop');
      }
    },
  });
  cancelStream.push(fenceMark + 'json\\n{"a": ');
  cancelStream.push('1}\\n');
  if (!cancelStream.cancelled || cancelUpdates !== 1 || !cancelToken.cancelled) {
    throw new Error('browser streaming cancellation');
  }
  if (cancelStream.push('more').length !== 0) throw new Error('browser cancellation stops events');
  const cancelledFence = cancelStream.result().fences[0];
  const cancelledFull = browserHighlighter.codeToTokensSync(cancelledFence.code, { lang: 'json' });
  if (JSON.stringify(cancelledFence.lines) !== JSON.stringify(cancelledFull.tokens)) {
    throw new Error('browser cancelled snapshot parity');
  }
  const prismHtml = semalume.prismHighlight('{"a": 1}', 'json', { highlighter: browserHighlighter });
  if (!prismHtml.includes('<span class="token punctuation">{</span>')) {
    throw new Error('browser prism adapter');
  }
  if (typeof semalume.createHighlighter !== 'function') {
    throw new Error('browser adapter exports');
  }
  document.body.dataset.result = 'PASS';
} catch (error) {
  document.body.dataset.result = 'FAIL';
  document.body.textContent = String((error && error.stack) || error);
}
</script>
</body>`;

const contentTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
};

const server = http.createServer((request, response) => {
  const pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
  if (pathname === '/') {
    response.writeHead(200, { 'content-type': contentTypes['.html'] });
    response.end(page);
    return;
  }
  const filePath = path.resolve(root, `.${pathname}`);
  if (!filePath.startsWith(`${root}${path.sep}`) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    response.writeHead(404, { 'content-type': 'text/plain' });
    response.end('not found');
    return;
  }
  response.writeHead(200, {
    'content-type': contentTypes[path.extname(filePath)] || 'application/octet-stream',
  });
  fs.createReadStream(filePath).pipe(response);
});

function forceKillChromeGroup(child) {
  if (!child || !child.pid) return;
  try {
    if (process.platform !== 'win32') {
      process.kill(-child.pid, 'SIGKILL');
      return;
    }
  } catch (_error) {
    // fall through to the direct kill
  }
  try {
    child.kill('SIGKILL');
  } catch (_error) {
    // already gone
  }
}

function runChrome(url) {
  return new Promise((resolve, reject) => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'semalume-browser-'));
    const child = spawn(
      browser,
      [
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
        `--user-data-dir=${profile}`,
        '--virtual-time-budget=15000',
        '--dump-dom',
        url,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' }
    );
    let output = '';
    let finishTimer = null;
    let finished = false;
    const finish = (result) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (finishTimer) clearTimeout(finishTimer);
      resolve(result);
    };
    child.stdout.on('data', (chunk) => {
      output += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      output += chunk.toString('utf8');
    });
    const timer = setTimeout(() => forceKillChromeGroup(child), 60000);
    child.on('error', (error) => {
      finish({ error, output, profile });
    });
    child.on('exit', (code, signal) => {
      // Chrome helper processes can outlive the browser process and keep the
      // stdio pipes open, delaying the 'close' event; reap the group and
      // stop waiting for pipe EOF after a short grace period.
      forceKillChromeGroup(child);
      finishTimer = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        finish({ code, signal, output, profile });
      }, 1000);
    });
    child.on('close', (code, signal) => {
      finish({ code, signal, output, profile });
    });
  });
}

function cleanupProfile(profile) {
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

async function main() {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  let result;
  try {
    result = await runChrome(`http://127.0.0.1:${port}/`);
  } finally {
    const closed = new Promise((resolve) => server.close(resolve));
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await closed;
  }
  cleanupProfile(result.profile);
  if (result.error) throw result.error;
  if (result.code !== 0) {
    throw new Error(`browser exited ${result.code}/${result.signal}: ${result.output.slice(0, 2000)}`);
  }
  if (!result.output.includes('data-result="PASS"')) {
    throw new Error(`browser wasm check failed: ${result.output.slice(0, 2000)}`);
  }
  console.log('browser wasm loading: all passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
