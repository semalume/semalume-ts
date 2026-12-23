'use strict';

// Cross-runtime fixture coverage: embedded-language tokenization (html with
// javascript), CRLF input, invalid-UTF-8 replacement input, diagnostics on
// malformed input, and formatter idempotence on fixture text.
const fs = require('fs');
const path = require('path');
const { Runtime, NotFoundError, InputError } = require('../index.js');

const root = path.resolve(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const artifact = (language) => {
  const base = `build/artifacts/languages/${language}/${language}`;
  return {
    grammar: read(`${base}.parg.json`),
    classification: read(`${base}.smls.json`),
  };
};

function roles(stream) {
  return stream.tokens
    .filter((token) => token.role !== 'whitespace')
    .map((token) => token.role);
}

const jsonArtifacts = artifact('json');
const jsonRuntime = new Runtime(jsonArtifacts.grammar, jsonArtifacts.classification);

const lf = '{"a": [1, true], "b": "é😀"}\n';
const crlf = '{"a": [1, true], "b": "é😀"}\r\n';
const lfStream = jsonRuntime.tokenize(lf);
const crlfStream = jsonRuntime.tokenize(crlf);
if (!lfStream.reconstructs(lf) || !crlfStream.reconstructs(crlf)) {
  throw new Error('CRLF/LF token stream does not reconstruct');
}
if (JSON.stringify(roles(lfStream)) !== JSON.stringify(roles(crlfStream))) {
  throw new Error('CRLF/LF role mismatch');
}

const malformed = '{"a": [1, 2, }';
const malformedStream = jsonRuntime.tokenize(malformed);
if (!malformedStream.reconstructs(malformed)) throw new Error('malformed stream does not reconstruct');
if (
  !malformedStream.diagnostics.some(
    (diagnostic) => diagnostic.code === 'parse-recovery' && diagnostic.isWarning
  )
) {
  throw new Error('malformed input must report parse-recovery diagnostics');
}
const jsonFormatModel = read('build/artifacts/formatting/json.smlf.json');
const malformedFormatted = jsonRuntime.format(malformed, jsonFormatModel);
if (malformedFormatted.formatted !== malformed) throw new Error('malformed input must be left untouched');

const invalidUtf8Text = Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d]).toString('utf8');
const invalidStream = jsonRuntime.tokenize(invalidUtf8Text);
if (!invalidStream.reconstructs(invalidUtf8Text)) {
  throw new Error('replacement-character input does not reconstruct');
}

const formatFixture = JSON.parse(read('grammars/conformance/format-result.json'));
for (const vector of formatFixture.vectors) {
  const raw = JSON.parse(jsonRuntime.formatJson(vector.input, jsonFormatModel));
  const result = jsonRuntime.format(vector.input, jsonFormatModel);
  if (result.formatted !== vector.formatted) throw new Error(`format vector ${vector.name}`);
  if (result.edits.length !== vector.edit_count) throw new Error(`format edit count ${vector.name}`);
  if (result.schemaVersion !== raw.schema_version) throw new Error(`format schemaVersion ${vector.name}`);
  for (const field of formatFixture.profile.result_fields) {
    if (!(field in raw)) throw new Error(`format result lacks ${field}`);
  }
  for (const edit of raw.edits) {
    for (const field of formatFixture.profile.edit_fields) {
      if (!(field in edit)) throw new Error(`format edit lacks ${field}`);
    }
  }
}

const errorFixture = JSON.parse(read('grammars/conformance/engine-errors.json'));
const errorVectors = Object.fromEntries(errorFixture.vectors.map((vector) => [vector.code, vector]));
function expectEngineError(action, code, expectedClass) {
  let caught = null;
  try {
    action();
  } catch (error) {
    caught = error;
  }
  if (!(caught instanceof expectedClass)) throw new Error(`expected typed ${code} error`);
  if (caught.code !== code) throw new Error(`expected code ${code}`);
  for (const field of errorFixture.profile.payload_fields) {
    if (!(field in caught.cause)) throw new Error(`error payload lacks ${field}`);
  }
  for (const [key, value] of Object.entries(errorVectors[code].details)) {
    if (caught.details[key] !== value) throw new Error(`error details mismatch for ${code}.${key}`);
  }
}
expectEngineError(
  () => jsonRuntime.tokenize('{"a": 1}', 'no_such_entry'),
  'unknown_entry',
  NotFoundError
);
expectEngineError(
  () => jsonRuntime.semanticTokens('{"a": 1}', 'utf-7'),
  'unsupported_encoding',
  InputError
);

const htmlArtifacts = artifact('html');
const jsArtifacts = artifact('javascript');
const htmlRuntime = new Runtime(htmlArtifacts.grammar, htmlArtifacts.classification, 'html', [
  { language: 'javascript', grammarJson: jsArtifacts.grammar, classificationJson: jsArtifacts.classification },
]);
const htmlInput = '<script>var x = 1;</script>\n';
const htmlStream = htmlRuntime.tokenize(htmlInput);
if (!htmlStream.reconstructs(htmlInput)) throw new Error('embedded html stream does not reconstruct');
if (!htmlStream.tokens.some((token) => token.language === 'javascript')) {
  throw new Error('embedded javascript tokens missing from html stream');
}

console.log('cross-runtime fixtures: all passed');
