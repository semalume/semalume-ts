'use strict';

// Shared token-stream parity: every runtime must reproduce the exact token
// records and diagnostics in grammars/conformance/token-stream.json.
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { Runtime } = require('../index.js');

const root = path.resolve(__dirname, '../..');
const fixture = JSON.parse(fs.readFileSync(path.join(root, 'grammars/conformance/token-stream.json'), 'utf8'));
const read = (language, suffix) =>
  fs.readFileSync(path.join(root, 'build/artifacts/languages', language, `${language}.${suffix}.json`), 'utf8');

function diagnosticRecord(diagnostic) {
  const record = {
    code: diagnostic.code,
    severity: diagnostic.severity,
    message: diagnostic.message,
  };
  for (const [key, field] of [
    ['offset', 'offset'],
    ['endOffset', 'endOffset'],
    ['line', 'line'],
    ['column', 'column'],
  ]) {
    if (diagnostic[field] !== undefined && diagnostic[field] !== null) record[key] = diagnostic[field];
  }
  return record;
}

for (const vector of fixture.vectors) {
  const language = vector.language;
  const embedded = (vector.embedded || []).map((entry) => ({
    language: entry,
    grammarJson: read(entry, 'parg'),
    classificationJson: read(entry, 'smls'),
  }));
  const runtime = new Runtime(read(language, 'parg'), read(language, 'smls'), language, embedded);
  const stream = JSON.parse(runtime.tokenizeJson(vector.input));
  const tokens = stream.tokens;
  const diagnostics = stream.diagnostics.map(diagnosticRecord);
  assert.deepStrictEqual(tokens, vector.tokens, `token-stream parity failed for ${vector.name}`);
  assert.deepStrictEqual(diagnostics, vector.diagnostics, `diagnostic parity failed for ${vector.name}`);
}

console.log(`token-stream parity: all ${fixture.vectors.length} vectors passed`);
