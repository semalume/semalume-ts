'use strict';

// Drop-in Shiki-compatible API surface backed by Semalume artifacts.
//
//   const { codeToHtml, codeToTokens } = require('semalume/shiki');
//   const html = await codeToHtml(code, { lang: 'json', theme, runtime, vocabulary });
//
// See highlighter.js for the engine and docs/adapters.md for migration notes.

const highlighter = require('./highlighter.js');

module.exports = {
  codeToHtml: highlighter.codeToHtml,
  codeToHtmlSync: highlighter.codeToHtmlSync,
  codeToTokens: highlighter.codeToTokens,
  codeToTokensSync: highlighter.codeToTokensSync,
  codeToTokensBase: highlighter.codeToTokensBase,
  createHighlighter: highlighter.createHighlighter,
  createHighlighterCore: highlighter.createHighlighterCore,
  getHighlighter: highlighter.getHighlighter,
  SemalumeHighlighter: highlighter.SemalumeHighlighter,
};
module.exports.default = module.exports;
