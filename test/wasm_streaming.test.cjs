'use strict';

// WASM streaming semantic-token API tests: chunk equivalence with full
// tokenization, editor replacements, cancellation, checkpoints/resume, and
// incomplete constructs (open strings/comments, CRLF, Unicode).

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { Runtime, StreamingTokenizer, SemalumeError } = require('../index.js');

const root = path.resolve(__dirname, '../..');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');
const grammar = read('build/artifacts/languages/json/json.parg.json');
const classification = read('build/artifacts/languages/json/json.smls.json');
const runtime = new Runtime(grammar, classification);

function assertEquivalent(tokenizer, text) {
  const full = runtime.tokenize(text);
  const stream = tokenizer.tokens();
  assert.ok(stream, 'stream present');
  assert.equal(stream.canonicalJson, full.canonicalJson, `stream mismatch at ${text.length} bytes`);
  const semantic = tokenizer.semanticTokens('utf-16');
  const fullSemantic = runtime.semanticTokens(text, 'utf-16');
  assert.deepEqual(semantic.data, fullSemantic.data, 'semantic token data matches');
}

const chunks = [
  '{',
  '"alpha": [1, 2,',
  '\n "beta": "unterminated',
  ' string",\n "c": true}',
  '\n',
];
const tokenizer = new StreamingTokenizer(grammar, classification);
let text = '';
for (const chunk of chunks) {
  const update = tokenizer.append(chunk);
  text += chunk;
  assert.equal(update.kind, 'semalume.stream-update');
  assert.equal(update.schema_version, '1.0.0');
  assert.equal(update.byte_length, Buffer.byteLength(text, 'utf8'));
  assertEquivalent(tokenizer, text);
}
// Editor replacement and whole-buffer replacement.
const start = text.indexOf('alpha');
const replaced = tokenizer.replaceRange(start, start + 'alpha'.length, 'gamma');
assert.ok(['incremental', 'full-fallback', 'memo-hit'].includes(replaced.update));
text = text.replace('alpha', 'gamma');
assertEquivalent(tokenizer, text);
tokenizer.replace('{"x": "café 😀"}\r\n');
assertEquivalent(tokenizer, '{"x": "café 😀"}\r\n');

// Cancellation blocks mutation until reset.
const checkpoint = tokenizer.checkpoint();
assert.equal(checkpoint.kind, 'semalume.stream-checkpoint');
tokenizer.cancel();
assert.equal(tokenizer.isCancelled(), true);
assert.throws(() => tokenizer.append('{}'), (error) => error instanceof SemalumeError && error.code === 'invalid_edit');
assert.deepEqual(tokenizer.checkpoint(), checkpoint);
tokenizer.resetCancellation();
assert.equal(tokenizer.isCancelled(), false);

// Resume from checkpoint in a fresh wasm session.
const resumed = StreamingTokenizer.resume(grammar, classification, checkpoint);
assert.equal(resumed.state().byte_length, Buffer.byteLength('{"x": "café 😀"}\r\n', 'utf8'));
resumed.append('{"y": 2}\n');
assertEquivalent(resumed, '{"x": "café 😀"}\r\n{"y": 2}\n');

// State payload shape.
const state = resumed.state();
assert.equal(state.kind, 'semalume.stream-state');
assert.equal(state.started, true);
assert.equal(state.language, 'json');
console.log('wasm streaming tests passed');
