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
import init, { Runtime, renderCss } from '/semalume-ts/pkg-web/semalume_ts.js';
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
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      output += chunk.toString('utf8');
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), 60000);
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ error, output, profile });
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, output, profile });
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
    await new Promise((resolve) => server.close(resolve));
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
