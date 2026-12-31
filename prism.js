'use strict';

// Prism adapter: Prism-compatible token HTML and a Prism plugin installer.
// Token classes follow the Prism token taxonomy mapped by
// grammars/mapping/ecosystem/prism-tokens.tsv (Prism token -> Semalume role),
// reversed here with the sensible broader classes for sub-roles, so existing
// Prism CSS themes style Semalume tokens without conversion.

const { SemalumeHighlighter } = require('./highlighter.js');

const PRISM_TOKEN_BY_ROLE = Object.freeze({
  comment: 'comment',
  'comment.block': 'comment',
  'comment.line': 'comment',
  'comment.documentation': 'comment',
  'comment.hashbang': 'comment',
  'comment.preprocessor': 'prolog',
  punctuation: 'punctuation',
  operator: 'operator',
  keyword: 'keyword',
  'keyword.constant': 'boolean',
  number: 'number',
  'entity.name.namespace': 'namespace',
  'entity.name.property': 'property',
  'entity.name.tag': 'tag',
  'entity.name.constant': 'constant',
  'entity.name.other': 'selector',
  'entity.name.builtin': 'builtin',
  'entity.name.entity': 'entity',
  'entity.name.function': 'function',
  'entity.name.class': 'class-name',
  'entity.name.variable': 'variable',
  'entity.name.attribute': 'attr-name',
  string: 'string',
  'string.symbol': 'symbol',
  'string.char': 'char',
  'string.regexp': 'regex',
  'markup.deleted': 'deleted',
  'markup.inserted': 'inserted',
  'markup.link': 'url',
});

const PRISM_TOKEN_BY_ROLE_ROOT = Object.freeze({
  comment: 'comment',
  keyword: 'keyword',
  number: 'number',
  string: 'string',
  punctuation: 'punctuation',
  operator: 'operator',
  entity: 'variable',
});

function prismTokenForRole(role) {
  if (!role) return null;
  const text = String(role);
  if (text === 'whitespace' || text === 'text' || text === 'invalid' || text === 'unparsed') return null;
  if (Object.prototype.hasOwnProperty.call(PRISM_TOKEN_BY_ROLE, text)) {
    return PRISM_TOKEN_BY_ROLE[text];
  }
  let best = null;
  for (const key of Object.keys(PRISM_TOKEN_BY_ROLE)) {
    if (text.startsWith(key + '.') && (best === null || key.length > best.length)) best = key;
  }
  if (best !== null) return PRISM_TOKEN_BY_ROLE[best];
  const root = text.split('.')[0];
  return PRISM_TOKEN_BY_ROLE_ROOT[root] || null;
}

// Prism's Prism.util.encode escapes `&`, `<` and non-breaking spaces.
function prismEscape(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\u00a0/g, ' ');
}

function prismHtmlFromResult(result) {
  return result.tokens
    .map((line) =>
      line
        .map((token) => {
          if (!token.content) return '';
          const prismToken = prismTokenForRole(token.role);
          if (!prismToken) return prismEscape(token.content);
          return `<span class="token ${prismToken}">${prismEscape(token.content)}</span>`;
        })
        .join('')
    )
    .join('\n');
}

function pickHighlightOptions(options) {
  const picked = {};
  for (const key of ['theme', 'vocabulary', 'profile', 'entry']) {
    if (options[key] !== undefined) picked[key] = options[key];
  }
  return picked;
}

function resolveHighlighter(options) {
  if (options && options.highlighter instanceof SemalumeHighlighter) return options.highlighter;
  return new SemalumeHighlighter(options || {});
}

function prismHighlight(code, language, options = {}) {
  const highlighter = resolveHighlighter(options);
  const result = highlighter.codeToTokensSync(
    code,
    Object.assign({}, pickHighlightOptions(options), { lang: language })
  );
  return prismHtmlFromResult(result);
}

function prismPlugin(Prism, options = {}) {
  if (
    !Prism ||
    typeof Prism !== 'object' ||
    typeof Prism.highlight !== 'function' ||
    !Prism.languages ||
    typeof Prism.languages !== 'object'
  ) {
    throw new TypeError('prismPlugin requires a Prism instance with highlight() and languages');
  }
  const highlighter = resolveHighlighter(options);
  const originalHighlight = Prism.highlight;
  const placeholders = [];
  const preload = Array.isArray(options.languages) ? options.languages : [];
  const registered = new Set();
  for (const token of [...highlighter.getLoadedLanguages(), ...preload]) {
    if (typeof token !== 'string') continue;
    const resolved = highlighter.resolveLanguage(token);
    if (!resolved || resolved.plaintext) continue;
    for (const key of [token, resolved.id]) {
      if (registered.has(key)) continue;
      registered.add(key);
      if (!Object.prototype.hasOwnProperty.call(Prism.languages, key)) {
        Prism.languages[key] = {};
        placeholders.push(key);
      }
    }
  }
  const patchedHighlight = function highlight(code, grammar, language) {
    const requested = language || options.defaultLanguage;
    if (requested) {
      const resolved = highlighter.resolveLanguage(requested);
      if (resolved && !resolved.plaintext) {
        return prismHighlight(code, requested, Object.assign({}, options, { highlighter }));
      }
    }
    return originalHighlight.apply(Prism, arguments);
  };
  Prism.highlight = patchedHighlight;
  let installed = true;
  return {
    Prism,
    highlighter,
    highlight(code, language) {
      return prismHighlight(code, language, Object.assign({}, options, { highlighter }));
    },
    uninstall() {
      if (!installed) return;
      installed = false;
      if (Prism.highlight === patchedHighlight) Prism.highlight = originalHighlight;
      for (const key of placeholders) {
        const grammar = Prism.languages[key];
        if (grammar && typeof grammar === 'object' && Object.keys(grammar).length === 0) {
          delete Prism.languages[key];
        }
      }
    },
  };
}

const installPrism = prismPlugin;

module.exports = {
  prismPlugin,
  installPrism,
  prismHighlight,
  prismTokenForRole,
  prismHtmlFromResult,
};
