'use strict';
const fs = require('fs');
const path = require('path');
const {
  Runtime,
  SemalumeError,
  NotFoundError,
  InputError,
} = require('../index.js');
const root = path.resolve(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const grammar = read('build/artifacts/languages/json/json.parg.json');
const classification = read('build/artifacts/languages/json/json.smls.json');
const theme = read('build/artifacts/themes/example-flavor.smlt.json');
const vocabulary = read('grammars/vocabulary/semalume-vocabulary.json');
const runtime = new Runtime(grammar, classification);
let unknownEntryError = null;
try {
  runtime.tokenize('{"a": 1}', 'no_such_entry');
} catch (error) {
  unknownEntryError = error;
}
if (!(unknownEntryError instanceof NotFoundError) || !(unknownEntryError instanceof SemalumeError)) {
  throw new Error('typed unknown-entry error class');
}
if (unknownEntryError.code !== 'unknown_entry') throw new Error('unknown-entry code');
if (unknownEntryError.details.entry !== 'no_such_entry') throw new Error('unknown-entry details');
if (!unknownEntryError.cause || unknownEntryError.cause.schema_version !== '1.0.0') {
  throw new Error('unknown-entry payload');
}
let encodingError = null;
try {
  runtime.semanticTokens('{"a": 1}', 'utf-7');
} catch (error) {
  encodingError = error;
}
if (!(encodingError instanceof InputError) || encodingError.code !== 'unsupported_encoding') {
  throw new Error('typed unsupported-encoding error');
}
const stream = runtime.tokenize('{"a": 1}');
if (stream.tokens.length !== 6 || stream.tokens[1].role !== 'entity.name.label') throw new Error('token parity');
if (!stream.canonicalJson.startsWith('{"diagnostics":[]')) throw new Error('canonical json');
if (stream.diagnostics.length !== 0) throw new Error('typed token diagnostics');
if (!stream.reconstructs('{"a": 1}')) throw new Error('token stream reconstructs');
const typedSemantic = runtime.semanticStream('{"a": [1, true]}');
if (typedSemantic.kind !== 'semalume.semantic-stream' || typedSemantic.schemaVersion !== '1.0.0') throw new Error('typed semantic stream');
if (typedSemantic.source.byteLength !== 16 || !typedSemantic.source.sha256.startsWith('sha256:')) throw new Error('typed semantic source');
if (typedSemantic.provenance.engineName !== 'semalume-rs' || !typedSemantic.id.startsWith('sha256:')) throw new Error('typed semantic provenance');
if (!typedSemantic.reconstructs('{"a": [1, true]}')) throw new Error('typed semantic reconstructs');
const typedTokens = runtime.semanticTokens('{"a": 1}');
if (typedTokens.encoding !== 'utf-16' || typedTokens.legend.typeName(typedTokens.data[0]) !== 'text') throw new Error('typed semantic tokens');
const typedEditor = runtime.editorTokens('{"a": 1}', 'utf-32');
if (typedEditor.kind !== 'semalume.editor-tokens' || typedEditor.encoding !== 'utf-32') throw new Error('typed editor tokens');
const typedPresentation = runtime.present('{"a": 1}', theme, vocabulary);
if (typedPresentation.kind !== 'semalume.presentation' || !typedPresentation.theme.version || !typedPresentation.spans.length) throw new Error('typed presentation');
if (!typedPresentation.spans[0].style) throw new Error('typed presentation style');
const typedFormat = runtime.format('{"a":1}');
if (typedFormat.formatted !== '{"a": 1}\n' || !typedFormat.changed || typedFormat.edits.length !== 1) throw new Error('typed format');
const tree = runtime.cst('{"a": [1, true]}');
if (!tree.complete || !tree.rootNode || tree.rootNode.kind !== 'document') throw new Error('typed cst');
if (!tree.nodes.some((node) => node.leaf)) throw new Error('typed cst leaf');
if (tree.text('{"a": [1, true]}', tree.root) !== '{"a": [1, true]}') throw new Error('typed cst text');
if (!tree.nodeById(tree.nodes[0].id) || tree.childrenOf(tree.root).length !== tree.rootNode.children.length) throw new Error('typed cst lookup');
const html = runtime.renderHtml('{"a": 1}', theme);
if (!html.startsWith('<span')) throw new Error('html');
const css = Runtime.renderCss(theme, vocabulary);
if (!css.includes('.sl-keyword-constant{color:#0550ae;background-color:#f6f8fa;font-weight:bold}')) throw new Error('css');
const ansi = runtime.renderAnsi('{"a": 1}', theme, vocabulary, 'truecolor');
if (!ansi.includes('\x1b[')) throw new Error('ansi');
const semanticStream = JSON.parse(runtime.semanticStreamJson('{"a": [1, true]}'));
if (semanticStream.kind !== 'semalume.semantic-stream') throw new Error('semantic stream kind');
if (semanticStream.schema_version !== '1.0.0') throw new Error('semantic stream schema');
if (semanticStream.language !== 'json') throw new Error('semantic stream language');
if (semanticStream.source.byte_length !== 16) throw new Error('semantic stream byte length');
if (!semanticStream.source.sha256.startsWith('sha256:')) throw new Error('semantic stream source hash');
if (semanticStream.provenance.engine_name !== 'semalume-rs') throw new Error('semantic stream engine');
if (!semanticStream.id.startsWith('sha256:')) throw new Error('semantic stream id');
if (semanticStream.tokens.reduce((n, t) => n + t.length, 0) !== 16) throw new Error('semantic stream coverage');
const semantic = JSON.parse(runtime.semanticTokensJson('{"a": 1}'));
if (semantic.encoding !== 'utf-16' || semantic.data.length % 5 !== 0) throw new Error('semantic tokens');
const editor = JSON.parse(runtime.editorTokensJson('{"a": 1}', 'utf-32'));
if (editor.encoding !== 'utf-32') throw new Error('editor tokens');
const presentation = JSON.parse(runtime.presentJson('{"a": 1}', theme, vocabulary));
if (presentation.kind !== 'semalume.presentation') throw new Error('presentation');
if (!runtime.renderLatex('{"a": 1}', theme, vocabulary).includes('\\textcolor')) throw new Error('latex');
if (runtime.renderPdf('{"a": 1}', theme, vocabulary)[0] !== 0x25) throw new Error('pdf');
if (runtime.renderDocx('{"a": 1}', theme, vocabulary)[0] !== 0x50) throw new Error('docx');
if (!runtime.renderDocxXml('{"a": 1}', theme, vocabulary).includes('<w:document')) throw new Error('docx xml');
const formatted = JSON.parse(runtime.formatJson('{"a":1}'));
if (formatted.formatted !== '{"a": 1}\n') throw new Error('format');
for (const language of ['markdown', 'adoc']) {
  const fixture = JSON.parse(read(`grammars/formatting/corpus/${language}.json`));
  const blockGrammar = read(`build/artifacts/languages/${language}/${language}.parg.json`);
  const blockClassification = read(`build/artifacts/languages/${language}/${language}.smls.json`);
  const blockModel = read(`build/artifacts/formatting/${language}.smlf.json`);
  const blockRuntime = new Runtime(blockGrammar, blockClassification);
  for (const c of fixture.document_cases) {
    const result = JSON.parse(blockRuntime.formatJson(c.input, blockModel));
    if (result.formatted !== c.formatted) throw new Error(`${language} document ${c.name}`);
    if (result.formatted !== c.input && result.edits.length !== 1) throw new Error(`${language} document edits ${c.name}`);
  }
  for (const c of fixture.range_cases) {
    const result = JSON.parse(blockRuntime.formatJson(c.input, blockModel, 'range', c.start, c.end));
    if (result.formatted !== c.formatted) throw new Error(`${language} range ${c.name}`);
  }
  for (const c of fixture.on_type_cases) {
    const result = JSON.parse(blockRuntime.formatJson(c.input, blockModel, 'on-type', undefined, undefined, c.offset, c.typed));
    if (result.formatted !== c.formatted) throw new Error(`${language} on-type ${c.name}`);
  }
}
console.log('ts runtime ok');
