'use strict';

// Canonical JSON conformance: runs the shared golden/checksum/error vectors in
// grammars/conformance/canonical-json.json against canonical.js.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { canonicalJson, sha256Hex } = require('../canonical.js');

async function main() {
  const fixturePath = path.resolve(__dirname, '../../grammars/conformance/canonical-json.json');
  assert.ok(fs.existsSync(fixturePath), `missing shared canonical conformance fixture: ${fixturePath}`);
  const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
  assert.equal(fixture.kind, 'semalume.canonical-json-conformance');

  for (const vector of fixture.vectors) {
    const value = JSON.parse(vector.input_json);
    assert.equal(canonicalJson(value), vector.canonical, vector.name);
  }
  for (const vector of fixture.checksum_vectors) {
    const value = JSON.parse(vector.input_json);
    const excluded = new Set(vector.excluded);
    const stripped = Object.fromEntries(
      Object.entries(value).filter(([key]) => !excluded.has(key))
    );
    assert.equal(canonicalJson(stripped), vector.canonical, vector.name);
    assert.equal('sha256:' + (await sha256Hex(canonicalJson(stripped))), vector.checksum, vector.name);
  }
  for (const vector of fixture.error_vectors) {
    assert.throws(() => canonicalJson(JSON.parse(vector.input_json)), undefined, vector.name);
  }
  console.log('canonical json conformance: all passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
