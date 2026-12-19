'use strict';

const wasm = require('./pkg/semalume_ts.js');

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

class TokenStream {
  constructor(payload, rawCanonical) {
    this.language = payload.language;
    this.entry = payload.entry;
    this.diagnostics = payload.diagnostics || [];
    this.tokens = (payload.tokens || []).map((token) => new Token(token));
    this.canonicalJson = rawCanonical || JSON.stringify(payload);
  }
}

class Runtime {
  constructor(grammarJson, classificationJson, language, embedded) {
    const embeddedJson = embedded && embedded.length
      ? JSON.stringify(embedded.map((entry) => ({
          language: entry.language,
          grammar_json: entry.grammarJson,
          classification_json: entry.classificationJson,
        })))
      : undefined;
    this._wasm = new wasm.Runtime(grammarJson, classificationJson, language, embeddedJson);
  }

  tokenizeJson(input, entry) {
    return this._wasm.tokenizeJson(input, entry);
  }

  semanticStreamJson(input, entry) {
    return this._wasm.semanticStreamJson(input, entry);
  }

  tokenize(input, entry) {
    const raw = this.tokenizeJson(input, entry);
    return new TokenStream(JSON.parse(raw), raw);
  }

  renderHtml(input, themeJson, entry) {
    return this._wasm.renderHtml(input, themeJson, entry);
  }

  renderAnsi(input, themeJson, vocabularyJson, mode, entry, profileJson) {
    return this._wasm.renderAnsi(input, themeJson, vocabularyJson, mode, entry, profileJson);
  }

  presentJson(input, themeJson, vocabularyJson, profileJson, entry) {
    return this._wasm.presentJson(input, themeJson, vocabularyJson, profileJson, entry);
  }

  renderLatex(input, themeJson, vocabularyJson, profileJson, entry) {
    return this._wasm.renderLatex(input, themeJson, vocabularyJson, profileJson, entry);
  }

  renderPdf(input, themeJson, vocabularyJson, profileJson, entry) {
    return this._wasm.renderPdf(input, themeJson, vocabularyJson, profileJson, entry);
  }

  renderDocx(input, themeJson, vocabularyJson, profileJson, entry) {
    return this._wasm.renderDocx(input, themeJson, vocabularyJson, profileJson, entry);
  }

  renderDocxXml(input, themeJson, vocabularyJson, profileJson, entry) {
    return this._wasm.renderDocxXml(input, themeJson, vocabularyJson, profileJson, entry);
  }

  semanticTokensJson(input, encoding = 'utf-16', entry) {
    return this._wasm.semanticTokensJson(input, encoding, entry);
  }

  editorTokensJson(input, encoding = 'utf-16', entry) {
    return this._wasm.editorTokensJson(input, encoding, entry);
  }

  formatJson(input, modelJson, mode = 'full', start, end, offset, typed, entry) {
    return this._wasm.formatJson(input, modelJson, mode, start, end, offset, typed, entry);
  }

  static renderCss(themeJson, vocabularyJson, profileJson) {
    return wasm.renderCss(themeJson, vocabularyJson, profileJson);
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

module.exports = {
  Runtime,
  Token,
  TokenStream,
  ...canonical,
  ...cache,
  ...bundle,
  ...registry,
  ...register,
  ...worker,
  ...editor,
  ...version,
};
