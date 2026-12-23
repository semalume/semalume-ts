'use strict';

// Explain inspector: CST capture path -> SMLS selector -> role -> style.
const fs = require('fs');
const path = require('path');
const { Runtime } = require('../index.js');

const root = path.resolve(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const grammar = read('build/artifacts/languages/json/json.parg.json');
const classification = read('build/artifacts/languages/json/json.smls.json');
const theme = read('build/artifacts/themes/example-flavor.smlt.json');
const vocabulary = read('grammars/vocabulary/semalume-vocabulary.json');
const runtime = new Runtime(grammar, classification);
const input = '{"a": 1}';

const plain = JSON.parse(runtime.explainJson(input, 2));
if (plain.kind !== 'semalume.explain' || plain.schema_version !== '1.0.0') throw new Error('explain kind');
if (plain.text !== '"a"' || plain.capture !== 'key_string') throw new Error('explain capture');
if (!plain.binding || plain.binding.role !== 'entity.name.label') throw new Error('explain binding');
if (plain.token.role !== 'entity.name.label') throw new Error('explain token role');
if (plain.style !== undefined) throw new Error('explain style without theme');

const styled = runtime.explain(input, 2, theme, vocabulary);
if (!styled.style || typeof styled.style.foreground !== 'string') throw new Error('explain resolved style');

const missing = JSON.parse(runtime.explainJson(input, input.length + 10));
if (missing.token !== null) throw new Error('explain out-of-range token');

console.log('explain inspector: all passed');
