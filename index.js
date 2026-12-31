'use strict';

// The wasm module is resolved lazily so the same facade serves Node (the
// nodejs target loads synchronously) and browsers/Workers (the web target is
// fetched and initialized through `init()` before the first call).
let wasm = null;
let wasmInit = null;

function wasmModule() {
  if (!wasm) wasm = require('./pkg/semalume_ts.js');
  return wasm;
}

const {
  SemalumeError,
  MissingArtifactError,
  ChecksumError,
  CompatibilityError,
  ValidationError,
  SchemaError,
  NotFoundError,
  GrammarError,
  InputError,
  IoError,
} = require('./bundle.js');

const ENGINE_ERROR_CLASSES = {
  checksum_mismatch: ChecksumError,
  blob_checksum_mismatch: ChecksumError,
  artifact_checksum_mismatch: ChecksumError,
  runtime_incompatible: CompatibilityError,
  vocabulary_version_mismatch: CompatibilityError,
  artifact_not_installed: MissingArtifactError,
  json: SchemaError,
  artifact_kind: SchemaError,
  unsupported_schema: SchemaError,
  missing_field: SchemaError,
  invalid_manifest: SchemaError,
  unsupported_manifest_schema: SchemaError,
  invalid_canonical: SchemaError,
  grammar_pairing: GrammarError,
  unknown_entry: NotFoundError,
  unknown_language: NotFoundError,
  unknown_document: NotFoundError,
  io: IoError,
  parse_failed: InputError,
  invalid_delegate: InputError,
  invalid_edit: InputError,
  unsupported_encoding: InputError,
  version_constraint: InputError,
  lock_mismatch: InputError,
  invalid_theme: ValidationError,
  invalid_lint: ValidationError,
};

function translateWasmError(thrown) {
  if (thrown instanceof SemalumeError) return thrown;
  if (typeof thrown !== 'string') return thrown;
  let payload;
  try {
    payload = JSON.parse(thrown);
  } catch (_error) {
    return new SemalumeError(thrown);
  }
  if (!payload || typeof payload !== 'object' || !payload.code || !payload.schema_version) {
    return new SemalumeError(thrown);
  }
  const Ctor = ENGINE_ERROR_CLASSES[payload.code] || SemalumeError;
  return new Ctor(payload.message || thrown, {
    code: payload.code,
    details: payload.details,
    cause: payload,
  });
}

function callWasm(fn) {
  try {
    return fn();
  } catch (error) {
    throw translateWasmError(error);
  }
}

// Browser/Worker entry: fetch and initialize the `pkg-web` build (ESM) once.
// Node callers never need this; the nodejs build loads on first use.
async function init(options) {
  if (wasm) return module.exports;
  if (!wasmInit) {
    wasmInit = (async () => {
      if (typeof WebAssembly === 'undefined') {
        throw new Error('WebAssembly is unavailable in this runtime');
      }
      const mod = await import('./pkg-web/semalume_ts.js');
      await mod.default(options);
      wasm = mod;
    })();
  }
  await wasmInit;
  return module.exports;
}

function utf8Length(text) {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length;
  if (typeof Buffer !== 'undefined') return Buffer.byteLength(text, 'utf8');
  return text.length;
}

function utf8Slice(text, start, end) {
  if (typeof TextEncoder !== 'undefined') {
    const bytes = new TextEncoder().encode(text).subarray(start, end);
    return new TextDecoder('utf-8').decode(bytes);
  }
  return Buffer.from(text, 'utf8').subarray(start, end).toString('utf8');
}

class Token {
  constructor(raw) {
    this.offset = raw.offset;
    this.length = raw.length;
    this.line = raw.line;
    this.column = raw.column;
    this.role = raw.role;
    this.modifiers = raw.modifiers || [];
    this.language = raw.language;
  }
}

class StreamDiagnostic {
  constructor(raw) {
    this.code = raw.code;
    this.severity = raw.severity;
    this.message = raw.message;
    this.rule = raw.rule;
    this.offset = raw.offset;
    this.endOffset = raw.endOffset;
    this.line = raw.line;
    this.column = raw.column;
    this.endLine = raw.endLine;
    this.endColumn = raw.endColumn;
  }

  get isError() {
    return this.severity === 'error';
  }

  get isWarning() {
    return this.severity === 'warning';
  }

  toString() {
    const location = this.line ? ` (${this.line}:${this.column || 1})` : '';
    return `${this.severity}: [${this.code}] ${this.message}${location}`;
  }
}

class TokenStream {
  constructor(payload, rawCanonical) {
    this.language = payload.language;
    this.entry = payload.entry;
    this.diagnostics = (payload.diagnostics || []).map((item) => new StreamDiagnostic(item));
    this.tokens = (payload.tokens || []).map((token) => new Token(token));
    this.canonicalJson = rawCanonical || JSON.stringify(payload);
  }

  reconstructs(input) {
    let cursor = 0;
    for (const token of this.tokens) {
      if (token.offset !== cursor) return false;
      cursor += token.length;
    }
    return cursor === utf8Length(input);
  }

  errors() {
    return this.diagnostics.filter((item) => item.isError);
  }
}

class SourceIdentity {
  constructor(raw) {
    this.encoding = raw.encoding;
    this.byteLength = raw.byte_length;
    this.sha256 = raw.sha256;
  }
}

class Provenance {
  constructor(raw) {
    this.grammarChecksum = raw.grammar_checksum;
    this.grammarSourceHash = raw.grammar_source_hash;
    this.semanticsChecksum = raw.semantics_checksum;
    this.semanticsSourceHash = raw.semantics_source_hash;
    this.vocabularyVersion = raw.vocabulary_version;
    this.engineName = raw.engine_name;
    this.engineVersion = raw.engine_version;
  }
}

class SemanticStream {
  constructor(payload) {
    this.kind = payload.kind;
    this.schemaVersion = payload.schema_version;
    this.language = payload.language;
    this.entry = payload.entry;
    this.source = new SourceIdentity(payload.source || {});
    this.provenance = new Provenance(payload.provenance || {});
    this.tokens = (payload.tokens || []).map((token) => new Token(token));
    this.diagnostics = (payload.diagnostics || []).map((item) => new StreamDiagnostic(item));
    this.id = payload.id;
  }

  reconstructs(input) {
    let cursor = 0;
    for (const token of this.tokens) {
      if (token.offset !== cursor) return false;
      cursor += token.length;
    }
    return cursor === utf8Length(input);
  }

  errors() {
    return this.diagnostics.filter((item) => item.isError);
  }
}

class TokenLegend {
  constructor(raw) {
    this.tokenTypes = raw.tokenTypes || [];
    this.tokenModifiers = raw.tokenModifiers || [];
  }

  typeName(index) {
    return this.tokenTypes[index];
  }

  modifierNames(mask) {
    const names = [];
    const bits = mask | 0;
    this.tokenModifiers.forEach((name, index) => {
      if ((bits & (1 << index)) !== 0) names.push(name);
    });
    return names;
  }
}

class SemanticTokens {
  constructor(payload) {
    this.kind = payload.kind;
    this.encoding = payload.encoding;
    this.resultId = payload.resultId;
    this.legend = new TokenLegend(payload.legend || {});
    this.data = payload.data || [];
  }
}

class EditorTokens {
  constructor(payload) {
    this.kind = payload.kind;
    this.schemaVersion = payload.schema_version;
    this.encoding = payload.encoding;
    this.resultId = payload.resultId;
    this.legend = new TokenLegend(payload.legend || {});
    this.data = payload.data || [];
  }
}

class FormatEdit {
  constructor(raw) {
    this.start = raw.start;
    this.end = raw.end;
    this.newText = raw.newText;
  }
}

class FormatResult {
  constructor(payload) {
    this.kind = payload.kind;
    this.schemaVersion = payload.schema_version;
    this.language = payload.language;
    this.mode = payload.mode;
    this.edits = (payload.edits || []).map((edit) => new FormatEdit(edit));
    this.formatted = payload.formatted;
  }

  get changed() {
    return this.edits.length > 0;
  }
}

class PresentationStyle {
  constructor(raw) {
    this.foreground = raw.foreground;
    this.background = raw.background;
    this.bold = Boolean(raw.bold);
    this.italic = Boolean(raw.italic);
    this.underline = Boolean(raw.underline);
    this.overline = Boolean(raw.overline);
    this.strikethrough = Boolean(raw.strikethrough);
    this.superscript = Boolean(raw.superscript);
    this.subscript = Boolean(raw.subscript);
    this.highlight = raw.highlight;
    this.fontFamily = raw.font_family;
    this.fontStyle = raw.font_style;
    this.fontWeight = raw.font_weight;
    this.fontWidth = raw.font_width;
  }
}

class ThemeRef {
  constructor(raw) {
    this.id = raw.id;
    this.version = raw.version;
    this.checksum = raw.checksum;
  }
}

class ProfileRef {
  constructor(raw) {
    this.id = raw.id;
    this.checksum = raw.checksum;
  }
}

class PresentationSpan {
  constructor(raw) {
    this.offset = raw.offset;
    this.length = raw.length;
    this.text = raw.text;
    this.role = raw.role;
    this.modifiers = raw.modifiers || [];
    this.language = raw.language;
    this.style = new PresentationStyle(raw.style || {});
  }
}

class Presentation {
  constructor(payload) {
    this.kind = payload.kind;
    this.schemaVersion = payload.schema_version;
    this.medium = payload.medium;
    this.vocabularyVersion = payload.vocabulary_version;
    this.theme = new ThemeRef(payload.theme || {});
    this.profile = payload.profile ? new ProfileRef(payload.profile) : null;
    this.media = payload.media || [];
    this.spans = (payload.spans || []).map((span) => new PresentationSpan(span));
  }
}

class CstNode {
  constructor(raw) {
    this.id = raw.id;
    this.kind = raw.kind;
    this.field = raw.field;
    this.path = raw.path;
    this.start = raw.start;
    this.end = raw.end;
    this.role = raw.role;
    this.modifiers = raw.modifiers || [];
    this.language = raw.language;
    this.recovery = Boolean(raw.recovery);
    this.trivia = Boolean(raw.trivia);
    this.children = raw.children || [];
  }

  get leaf() {
    return this.children.length === 0;
  }
}

class Cst {
  constructor(payload) {
    this.kind = payload.kind;
    this.schemaVersion = payload.schema_version;
    this.textHash = payload.text_hash;
    this.complete = Boolean(payload.complete);
    this.root = payload.root;
    this.nodes = (payload.nodes || []).map((node) => new CstNode(node));
  }

  get rootNode() {
    return this.nodes[this.root];
  }

  node(index) {
    return this.nodes[index];
  }

  nodeById(id) {
    return this.nodes.find((node) => node.id === id);
  }

  childrenOf(index) {
    const parent = typeof index === 'number' ? this.nodes[index] : index;
    if (!parent) return [];
    return parent.children.map((child) => this.nodes[child]).filter(Boolean);
  }

  text(input, index) {
    const node = typeof index === 'number' ? this.nodes[index] : index;
    if (!node) return '';
    return utf8Slice(input, node.start, node.end);
  }
}

class Runtime {
  constructor(grammarJson, classificationJson, language, embedded, compiledPlanJson) {
    const embeddedJson = embedded && embedded.length
      ? JSON.stringify(embedded.map((entry) => {
          const mapped = {
            language: entry.language,
            grammar_json: entry.grammarJson,
            classification_json: entry.classificationJson,
          };
          if (entry.compiledPlanJson) mapped.compiled_plan_json = entry.compiledPlanJson;
          return mapped;
        }))
      : undefined;
    this._wasm = callWasm(
      () => new (wasmModule().Runtime)(
        grammarJson,
        classificationJson,
        language,
        embeddedJson,
        compiledPlanJson
      )
    );
    // Language id the runtime tokenizes with. When the caller omits it, the
    // engine derives it from the classification document; parse lazily so the
    // constructor stays allocation-free for callers that never read it.
    this._language = language || null;
    this._classificationJson = classificationJson;
  }

  get language() {
    if (!this._language) {
      let derived = null;
      try {
        const classification = JSON.parse(this._classificationJson);
        if (classification && typeof classification.language === 'string' && classification.language) {
          derived = classification.language;
        }
      } catch (_error) {
        derived = null;
      }
      this._language = derived || 'language';
    }
    return this._language;
  }

  tokenizeJson(input, entry) {
    return callWasm(() => this._wasm.tokenizeJson(input, entry));
  }

  precompile() {
    return callWasm(() => this._wasm.precompile());
  }

  tokenizeBatchJson(inputs, entry) {
    return callWasm(() => this._wasm.tokenizeBatchJson(inputs, entry));
  }

  tokenizeBatch(inputs, entry) {
    return this.tokenizeBatchJson(inputs, entry).map((raw) => new TokenStream(JSON.parse(raw), raw));
  }

  semanticStreamJson(input, entry) {
    return callWasm(() => this._wasm.semanticStreamJson(input, entry));
  }

  tokenize(input, entry) {
    const raw = this.tokenizeJson(input, entry);
    return new TokenStream(JSON.parse(raw), raw);
  }

  semanticStream(input, entry) {
    return new SemanticStream(JSON.parse(this.semanticStreamJson(input, entry)));
  }

  renderHtml(input, themeJson, entry) {
    return callWasm(() => this._wasm.renderHtml(input, themeJson, entry));
  }

  renderAnsi(input, themeJson, vocabularyJson, mode, entry, profileJson) {
    return callWasm(() => this._wasm.renderAnsi(input, themeJson, vocabularyJson, mode, entry, profileJson));
  }

  presentJson(input, themeJson, vocabularyJson, profileJson, entry) {
    return callWasm(() => this._wasm.presentJson(input, themeJson, vocabularyJson, profileJson, entry));
  }

  present(input, themeJson, vocabularyJson, profileJson, entry) {
    return new Presentation(JSON.parse(this.presentJson(input, themeJson, vocabularyJson, profileJson, entry)));
  }

  renderLatex(input, themeJson, vocabularyJson, profileJson, entry) {
    return callWasm(() => this._wasm.renderLatex(input, themeJson, vocabularyJson, profileJson, entry));
  }

  renderPdf(input, themeJson, vocabularyJson, profileJson, entry) {
    return callWasm(() => this._wasm.renderPdf(input, themeJson, vocabularyJson, profileJson, entry));
  }

  renderDocx(input, themeJson, vocabularyJson, profileJson, entry) {
    return callWasm(() => this._wasm.renderDocx(input, themeJson, vocabularyJson, profileJson, entry));
  }

  renderDocxXml(input, themeJson, vocabularyJson, profileJson, entry) {
    return callWasm(() => this._wasm.renderDocxXml(input, themeJson, vocabularyJson, profileJson, entry));
  }

  semanticTokensJson(input, encoding = 'utf-16', entry) {
    return callWasm(() => this._wasm.semanticTokensJson(input, encoding, entry));
  }

  semanticTokens(input, encoding = 'utf-16', entry) {
    return new SemanticTokens(JSON.parse(this.semanticTokensJson(input, encoding, entry)));
  }

  editorTokensJson(input, encoding = 'utf-16', entry) {
    return callWasm(() => this._wasm.editorTokensJson(input, encoding, entry));
  }

  editorTokens(input, encoding = 'utf-16', entry) {
    return new EditorTokens(JSON.parse(this.editorTokensJson(input, encoding, entry)));
  }

  formatJson(input, modelJson, mode = 'full', start, end, offset, typed, entry) {
    return callWasm(() => this._wasm.formatJson(input, modelJson, mode, start, end, offset, typed, entry));
  }

  format(input, modelJson, mode = 'full', start, end, offset, typed, entry) {
    return new FormatResult(JSON.parse(this.formatJson(input, modelJson, mode, start, end, offset, typed, entry)));
  }

  cstJson(input, entry) {
    return callWasm(() => this._wasm.cstJson(input, entry));
  }

  cst(input, entry) {
    return new Cst(JSON.parse(this.cstJson(input, entry)));
  }

  explainJson(input, offset, themeJson, vocabularyJson, profileJson, entry) {
    return callWasm(() => this._wasm.explainJson(input, offset, themeJson, vocabularyJson, profileJson, entry));
  }

  explain(input, offset, themeJson, vocabularyJson, profileJson, entry) {
    return JSON.parse(this.explainJson(input, offset, themeJson, vocabularyJson, profileJson, entry));
  }

  static renderCss(themeJson, vocabularyJson, profileJson) {
    return callWasm(() => wasmModule().renderCss(themeJson, vocabularyJson, profileJson));
  }
}

class StreamingTokenizer {
  constructor(grammarJson, classificationJson, options = {}) {
    this._wasm = callWasm(() => {
      const wasm = wasmModule();
      return new wasm.StreamingTokenizer(
        grammarJson,
        classificationJson,
        options.language ?? null,
        options.entry ?? null,
        options.uri ?? null,
      );
    });
  }

  static resumeJson(grammarJson, classificationJson, checkpointJson, language = null) {
    const raw = callWasm(() => wasmModule().StreamingTokenizer.resumeJson(
      grammarJson,
      classificationJson,
      language,
      checkpointJson,
    ));
    const instance = Object.create(StreamingTokenizer.prototype);
    instance._wasm = raw;
    return instance;
  }

  static resume(grammarJson, classificationJson, checkpoint, language = null) {
    return StreamingTokenizer.resumeJson(
      grammarJson,
      classificationJson,
      typeof checkpoint === 'string' ? checkpoint : JSON.stringify(checkpoint),
      language,
    );
  }

  appendJson(chunk) {
    return callWasm(() => this._wasm.appendJson(chunk));
  }

  append(chunk) {
    return JSON.parse(this.appendJson(chunk));
  }

  replaceJson(text) {
    return callWasm(() => this._wasm.replaceJson(text));
  }

  replace(text) {
    return JSON.parse(this.replaceJson(text));
  }

  replaceRangeJson(start, end, text) {
    return callWasm(() => this._wasm.replaceRangeJson(start, end, text));
  }

  replaceRange(start, end, text) {
    return JSON.parse(this.replaceRangeJson(start, end, text));
  }

  tokensJson() {
    return callWasm(() => this._wasm.tokensJson());
  }

  tokens() {
    const raw = this.tokensJson();
    return raw === 'null' ? null : new TokenStream(JSON.parse(raw));
  }

  semanticTokensJson(encoding = 'utf-16') {
    return callWasm(() => this._wasm.semanticTokensJson(encoding));
  }

  semanticTokens(encoding = 'utf-16') {
    return new SemanticTokens(JSON.parse(this.semanticTokensJson(encoding)));
  }

  stateJson() {
    return callWasm(() => this._wasm.stateJson());
  }

  state() {
    return JSON.parse(this.stateJson());
  }

  checkpointJson() {
    return callWasm(() => this._wasm.checkpointJson());
  }

  checkpoint() {
    return JSON.parse(this.checkpointJson());
  }

  cancel() {
    callWasm(() => this._wasm.cancel());
  }

  resetCancellation() {
    callWasm(() => this._wasm.resetCancellation());
  }

  isCancelled() {
    return callWasm(() => this._wasm.isCancelled());
  }
}

const canonical = require('./canonical.js');
const cache = require('./cache.js');
const bundle = require('./bundle.js');
const registry = require('./registry.js');
const register = require('./register.js');
const worker = require('./worker.js');
const editor = require('./editor.js');
const version = require('./version.js');
const highlighter = require('./highlighter.js');
const streaming = require('./streaming.js');
const markdown = require('./markdown.js');
const prism = require('./prism.js');

module.exports = {
  init,
  Runtime,
  StreamingTokenizer,
  Token,
  TokenStream,
  StreamDiagnostic,
  SourceIdentity,
  Provenance,
  SemanticStream,
  TokenLegend,
  SemanticTokens,
  EditorTokens,
  FormatEdit,
  FormatResult,
  PresentationStyle,
  ThemeRef,
  ProfileRef,
  PresentationSpan,
  Presentation,
  CstNode,
  Cst,
  ...canonical,
  ...cache,
  ...bundle,
  ...registry,
  ...register,
  ...worker,
  ...editor,
  ...version,
  ...highlighter,
  ...streaming,
  ...markdown,
  prismPlugin: prism.prismPlugin,
  installPrism: prism.installPrism,
  prismHighlight: prism.prismHighlight,
  prismTokenForRole: prism.prismTokenForRole,
};
