'use strict'

// Full-registry token-stream digest parity: every runtime must reproduce the
// canonical stream SHA-256 recorded in grammars/conformance/token-stream-digests.json.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { Runtime } = require('../index.js');

const root = path.resolve(__dirname, '../..');
const fixturePath = path.join(root, 'grammars/conformance/token-stream-digests.json');
if (!fs.existsSync(fixturePath)) {
  console.log(`token-stream digest parity: skipped (missing ${fixturePath})`);
  process.exit(0);
}
const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
const shard = process.env.SEMALUME_PARITY_SHARD
  ? Number.parseInt(process.env.SEMALUME_PARITY_SHARD, 10)
  : null;
const requireAll = ['1', 'true'].includes(process.env.SEMALUME_PARITY_REQUIRE_ALL);
const read = (language, suffix) =>
  fs.readFileSync(path.join(root, 'build/artifacts/languages', language, `${language}.${suffix}.json`), 'utf8');

let checked = 0;
let skipped = 0;
for (const language of fixture.languages) {
  const vectors = fixture.vectors.filter((vector) => vector.language === language &&
    (shard === null || vector.shard === shard));
  if (vectors.length === 0) continue;

  let grammar;
  let classification;
  try {
    grammar = read(language, 'parg');
    classification = read(language, 'smls');
  } catch (_error) {
    skipped += vectors.length;
    continue;
  }
  const embedded = (vectors[0].embedded || []).map((dependency) => ({
    language: dependency,
    grammarJson: read(dependency, 'parg'),
    classificationJson: read(dependency, 'smls'),
  }));
  const runtime = new Runtime(grammar, classification, language, embedded);
  for (const vector of vectors) {
    const stream = runtime.tokenize(vector.input);
    const actual = crypto.createHash('sha256').update(stream.canonicalJson).digest('hex');
    assert.strictEqual(actual, vector.stream_sha256, `digest mismatch for ${vector.name}`);
    checked += 1;
  }
}
assert.ok(checked > 0, 'digest parity checked no vectors');
if (requireAll) assert.strictEqual(skipped, 0, `skipped ${skipped} vectors while SEMALUME_PARITY_REQUIRE_ALL is set`);
console.log(`token-stream digest parity: ${checked} checked, ${skipped} skipped`);
