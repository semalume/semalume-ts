'use strict';

// Semalume highlighter core and Shiki-compatible adapter surface.
//
// One engine backs every adapter (Shiki-style codeToHtml/codeToTokens,
// Markdown-it, Prism, remark/rehype/Astro, and streaming fences): it resolves
// languages from registered runtimes, bundle/register loaders, or inline
// compiled artifact specs; resolves themes from semalume.theme artifacts (or a
// themeBridge hook that converts TextMate/VS Code/Prism themes); resolves
// vocabulary-backed presentation styles; and renders both Shiki-shaped tokens
// and HTML.
//
// `codeToHtml` / `codeToTokens` / `createHighlighter` mirror Shiki's async
// surface. `codeToHtmlSync` / `codeToTokensSync` are the synchronous path used
// by Markdown-it and other synchronous pipelines; they require languages and
// themes to be loaded already.

const {
  SemalumeError,
  ValidationError,
  NotFoundError,
} = require('./bundle.js');

// Common ecosystem aliases. An alias only resolves when its target language
// id is actually loaded (or configured through `aliases`); loader-provided
// package aliases take precedence.
const BUILTIN_LANGUAGE_ALIASES = Object.freeze({
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  py: 'python',
  rb: 'ruby',
  rs: 'rust',
  md: 'markdown',
  yml: 'yaml',
  sh: 'shell',
  bash: 'shell',
  'c++': 'cpp',
  golang: 'go',
});

const PLAINTEXT_ALIASES = new Set(['text', 'txt', 'plain', 'plaintext', 'none']);

function normalizeKey(value) {
  return String(value).trim().toLowerCase();
}

function isRuntimeLike(value) {
  return Boolean(
    value &&
      typeof value === 'object' &&
      typeof value.tokenizeJson === 'function' &&
      typeof value.presentJson === 'function'
  );
}

function isSemalumeTheme(value) {
  if (!value || typeof value !== 'object') return false;
  if (value.kind === 'semalume.theme') return true;
  return Array.isArray(value.selectors) && (value.base !== undefined || value.fallback !== undefined);
}

function normalizeVocabulary(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && typeof value.text === 'string') return value.text;
  if (typeof value === 'object') return JSON.stringify(value);
  throw new ValidationError('vocabulary must be a vocabulary JSON string or object');
}

function normalizeProfile(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && typeof value.text === 'string') return value.text;
  if (typeof value === 'object') return JSON.stringify(value);
  throw new ValidationError('profile must be a JSON string or object');
}

function themeColors(parsed) {
  const base = (parsed && parsed.base) || {};
  const fallback = (parsed && parsed.fallback && parsed.fallback.style) || {};
  return {
    fg: base.foreground || fallback.foreground || undefined,
    bg: base.background || fallback.background || undefined,
  };
}

function rootStyleFor(fg, bg) {
  const parts = [];
  if (bg) parts.push(`background-color:${bg}`);
  if (fg) parts.push(`color:${fg}`);
  return parts.join(';');
}

function themeClassNameFromId(id) {
  const safe = String(id || 'theme').replace(/[^A-Za-z0-9_-]+/g, '-');
  return `sl-theme-${safe}`;
}

function escapeHtmlText(text) {
  // Matches hast-util-to-html's default text subset used by Shiki: `&` and `<`.
  let out = '';
  let last = 0;
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index];
    let replacement = null;
    if (ch === '&') replacement = '&#x26;';
    else if (ch === '<') replacement = '&#x3C;';
    if (replacement !== null) {
      out += text.slice(last, index) + replacement;
      last = index + 1;
    }
  }
  return last === 0 ? text : out + text.slice(last);
}

function escapeHtmlAttr(text) {
  let out = '';
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index];
    let replacement = null;
    if (ch === '"') replacement = '&#x22;';
    else if (ch === '&') replacement = '&#x26;';
    else if (ch === "'") replacement = '&#x27;';
    else if (ch === '`') replacement = '&#x60;';
    else if (ch === '\0') replacement = '&#x0;';
    out += replacement !== null ? replacement : ch;
  }
  return out;
}

function styleStringFromHtmlStyle(htmlStyle) {
  if (!htmlStyle) return '';
  const parts = [];
  for (const [key, value] of Object.entries(htmlStyle)) {
    if (value === undefined || value === null || value === '') continue;
    parts.push(`${key}:${value}`);
  }
  return parts.join(';');
}

function roleClasses(role, modifiers, prefix) {
  if (!role) return [];
  const classes = [`${prefix}${String(role).replace(/\./g, '-')}`];
  if (Array.isArray(modifiers)) {
    for (const modifier of modifiers) {
      if (modifier) classes.push(`${prefix}mod-${modifier}`);
    }
  }
  return classes;
}

function buildStyleInfo(style, options) {
  const { rootBg, role, modifiers, language, classPrefix, includeClasses } = options;
  const htmlStyle = {};
  let color;
  let bgColor;
  let fontStyle = 0;
  if (style && typeof style === 'object') {
    if (style.foreground) {
      color = style.foreground;
      htmlStyle.color = style.foreground;
    }
    const background = style.highlight || style.background;
    if (background && background !== rootBg) {
      bgColor = background;
      htmlStyle['background-color'] = background;
    }
    const decoration = [];
    if (style.italic || style.font_style === 'italic' || style.font_style === 'oblique') {
      fontStyle |= 1;
      htmlStyle['font-style'] = style.font_style || 'italic';
    }
    if (
      style.bold ||
      (style.font_weight !== undefined &&
        style.font_weight !== null &&
        (String(style.font_weight) === 'bold' || /^[6-9]00$/.test(String(style.font_weight))))
    ) {
      fontStyle |= 2;
      htmlStyle['font-weight'] = style.font_weight !== undefined && style.font_weight !== null
        ? String(style.font_weight)
        : 'bold';
    }
    if (style.underline) {
      fontStyle |= 4;
      decoration.push('underline');
    }
    if (style.overline) decoration.push('overline');
    if (style.strikethrough) {
      fontStyle |= 8;
      decoration.push('line-through');
    }
    if (decoration.length > 0) htmlStyle['text-decoration'] = decoration.join(' ');
    if (style.font_family) htmlStyle['font-family'] = style.font_family;
    if (style.font_width) htmlStyle['font-stretch'] = style.font_width;
    if (style.superscript) {
      htmlStyle['vertical-align'] = 'super';
      htmlStyle['font-size'] = 'smaller';
    } else if (style.subscript) {
      htmlStyle['vertical-align'] = 'sub';
      htmlStyle['font-size'] = 'smaller';
    }
  }
  const classes = includeClasses ? roleClasses(role, modifiers, classPrefix) : [];
  return {
    color,
    bgColor,
    fontStyle,
    htmlStyle,
    classes,
    className: classes.length > 0 ? classes.join(' ') : '',
  };
}

function makeThemedToken(content, offset, info, role, modifiers, language) {
  return {
    content,
    offset,
    color: info.color,
    bgColor: info.bgColor,
    fontStyle: info.fontStyle,
    htmlStyle: info.htmlStyle,
    role: role || 'text',
    modifiers: Array.isArray(modifiers) ? modifiers.slice() : [],
    language: language === undefined ? undefined : language,
    classes: info.classes.slice(),
    className: info.className,
  };
}

// Splits style-bearing spans into Shiki-style line arrays. Each span content
// partitions `code`; newlines (including CRLF, where the CR is dropped from
// rendered content but still advances the global offset) start a new line.
function spansToLines(spans, code, options) {
  const lines = [[]];
  let offset = 0;
  let current = null;
  let currentInfo = null;
  let currentSpan = null;

  const flush = () => {
    if (current && current.content.length > 0) {
      const line = lines[lines.length - 1];
      const token = makeThemedToken(
        current.content,
        current.offset,
        currentInfo,
        currentSpan.role,
        currentSpan.modifiers,
        currentSpan.language
      );
      line.push(token);
    }
    current = null;
    currentInfo = null;
    currentSpan = null;
  };

  for (const span of spans) {
    const text = span.content;
    for (let index = 0; index < text.length; ) {
      const codePoint = text.codePointAt(index);
      const ch = String.fromCodePoint(codePoint);
      const width = ch.length;
      if (ch === '\r' && code[offset + 1] === '\n') {
        // CRLF: the CR belongs to the line ending, not to rendered content.
        flush();
        offset += 1;
        index += 1;
        continue;
      }
      if (ch === '\n') {
        flush();
        lines.push([]);
        offset += 1;
        index += 1;
        continue;
      }
      if (!current) {
        current = { content: '', offset };
        currentSpan = span;
        currentInfo = buildStyleInfo(span.style, {
          rootBg: options.rootBg,
          role: span.role,
          modifiers: span.modifiers,
          language: span.language,
          classPrefix: options.classPrefix,
          includeClasses: options.includeClasses,
        });
      }
      current.content += ch;
      offset += width;
      index += width;
    }
    flush();
  }
  flush();
  return lines;
}

function splitPlaintextLines(code) {
  const lines = [[]];
  let offset = 0;
  let content = '';
  let start = 0;
  const info = {
    color: undefined,
    bgColor: undefined,
    fontStyle: 0,
    htmlStyle: {},
    classes: [],
    className: '',
  };
  const push = () => {
    if (content.length > 0) {
      lines[lines.length - 1].push(makeThemedToken(content, start, info, 'text', [], undefined));
    }
    content = '';
  };
  for (let index = 0; index < code.length; ) {
    const codePoint = code.codePointAt(index);
    const ch = String.fromCodePoint(codePoint);
    const width = ch.length;
    if (ch === '\r' && code[index + 1] === '\n') {
      push();
      offset += 1;
      index += 1;
      continue;
    }
    if (ch === '\n') {
      push();
      lines.push([]);
      offset += 1;
      index += 1;
      continue;
    }
    if (content.length === 0) start = offset;
    content += ch;
    offset += width;
    index += width;
  }
  push();
  return lines;
}

function flattenTokenLines(lines) {
  const flat = [];
  for (const line of lines) {
    for (const token of line) flat.push(token);
  }
  return flat;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeTransformers(value) {
  if (value === undefined || value === null) return [];
  const list = Array.isArray(value) ? value : [value];
  return list.filter((transformer) => transformer && typeof transformer === 'object');
}

function orderedTransformers(value) {
  return normalizeTransformers(value)
    .map((transformer, index) => ({
      transformer,
      index,
      rank: transformer.enforce === 'pre' ? 0 : transformer.enforce === 'post' ? 2 : 1,
    }))
    .sort((left, right) => left.rank - right.rank || left.index - right.index)
    .map((entry) => entry.transformer);
}

function transformersFor(highlighter, options) {
  return orderedTransformers(options && options.transformers);
}

function addClassToHast(node, className) {
  if (!node || !className) return node;
  node.properties ||= {};
  if (typeof node.properties.class === 'string') {
    node.properties.class = node.properties.class.split(/\s+/).filter(Boolean);
  }
  if (!Array.isArray(node.properties.class)) node.properties.class = [];
  const targets = Array.isArray(className) ? className : String(className).split(/\s+/);
  for (const target of targets) {
    if (target && !node.properties.class.includes(target)) node.properties.class.push(target);
  }
  return node;
}

function makeElementNode(tagName, properties = {}, children = []) {
  return { type: 'element', tagName, properties, children };
}

function makeTextNode(value) {
  return { type: 'text', value: String(value) };
}

const VOID_HTML_ELEMENTS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta',
  'param', 'source', 'track', 'wbr',
]);

function serializeHastNode(node) {
  if (node === undefined || node === null) return '';
  if (typeof node === 'string') return escapeHtmlText(node);
  if (Array.isArray(node)) return node.map(serializeHastNode).join('');
  if (node.type === 'text') return escapeHtmlText(node.value === undefined ? '' : String(node.value));
  if (node.type === 'root') return (node.children || []).map(serializeHastNode).join('');
  if (node.type !== 'element' || !node.tagName) return '';
  let out = `<${node.tagName}`;
  const properties = node.properties || {};
  for (const rawKey of Object.keys(properties)) {
    const value = properties[rawKey];
    if (value === undefined || value === null || value === false) continue;
    let attrName = rawKey;
    if (rawKey === 'className' || rawKey === 'class') attrName = 'class';
    else if (rawKey === 'tabIndex' || rawKey === 'tabindex') attrName = 'tabindex';
    if (Array.isArray(value)) {
      out += ` ${attrName}="${escapeHtmlAttr(value.map((item) => String(item)).join(' '))}"`;
    } else if (value === true) {
      out += ` ${attrName}`;
    } else {
      out += ` ${attrName}="${escapeHtmlAttr(String(value))}"`;
    }
  }
  out += '>';
  if (VOID_HTML_ELEMENTS.has(node.tagName)) return out;
  out += (node.children || []).map(serializeHastNode).join('');
  out += `</${node.tagName}>`;
  return out;
}

function createTransformerContext({ state, options, highlighter }) {
  const contextOptions = options || {};
  const context = {
    meta: isPlainObject(contextOptions.meta) ? contextOptions.meta : {},
    options: contextOptions,
    addClassToHast,
    codeToTokens: (code, callOptions = {}) => {
      if (!highlighter) throw new Error('codeToTokens is unavailable in this transformer context');
      return highlighter.codeToTokensSync(code, { ...contextOptions, ...callOptions, transformers: [] });
    },
    codeToHast: (code, callOptions = {}) => {
      if (!highlighter) throw new Error('codeToHast is unavailable in this transformer context');
      const merged = { ...contextOptions, ...callOptions, transformers: [] };
      const result = highlighter.codeToTokensSync(code, merged);
      return buildTokensHast(result, merged, null, { source: result._source }).root;
    },
    get source() { return state.source; },
    get tokens() { return state.tokens; },
    get root() { return state.root; },
    get pre() { return state.pre; },
    get code() { return state.code; },
    get lines() { return state.lines; },
    get structure() { return contextOptions.structure || 'classic'; },
  };
  return context;
}

function buildTokensHast(result, options = {}, highlighter = null, extras = {}) {
  const opts = options || {};
  const transformers = transformersFor(highlighter, opts);
  const classes = ['shiki'];
  if (result.themeClassName) classes.push(result.themeClassName);
  let rootStyle = result.rootStyle || '';
  if (opts.rootStyle === false) rootStyle = '';
  else if (typeof opts.rootStyle === 'string') rootStyle = opts.rootStyle;
  const preProperties = { class: classes.join(' ') };
  if (rootStyle) preProperties.style = rootStyle;
  if (opts.tabindex !== false && opts.tabindex !== null) {
    preProperties.tabindex = opts.tabindex === undefined ? '0' : String(opts.tabindex);
  }
  const preNode = makeElementNode('pre', preProperties, []);
  const codeNode = makeElementNode(
    'code',
    opts.codeClass ? { class: String(opts.codeClass) } : {},
    []
  );
  const tokens = result.tokens || [];
  const source = extras.source !== undefined
    ? extras.source
    : result._source !== undefined
      ? result._source
      : tokens.map((line) => line.map((token) => token.content).join('')).join('\n');
  const state = {
    source,
    tokens,
    root: null,
    pre: preNode,
    code: codeNode,
    lines: [],
  };
  const contextOptions = {
    ...opts,
    lang: result.lang,
    themeName: result.themeName,
    fg: result.fg,
    bg: result.bg,
    rootStyle: result.rootStyle,
  };
  const context = createTransformerContext({ state, options: contextOptions, highlighter });
  const includeClasses = opts.includeClasses !== false;
  const codeChildren = codeNode.children;
  for (let lineIndex = 0; lineIndex < tokens.length; lineIndex += 1) {
    if (lineIndex > 0) codeChildren.push(makeTextNode('\n'));
    const lineTokens = tokens[lineIndex] || [];
    const lineNode = makeElementNode('span', { class: 'line' }, []);
    let column = 0;
    for (const token of lineTokens) {
      if (!token || token.content.length === 0) continue;
      const tokenProperties = {};
      if (includeClasses && token.classes && token.classes.length > 0) {
        tokenProperties.class = token.classes.join(' ');
      }
      const styleString = styleStringFromHtmlStyle(token.htmlStyle);
      if (styleString) tokenProperties.style = styleString;
      let tokenNode = makeElementNode('span', tokenProperties, [makeTextNode(token.content)]);
      for (const transformer of transformers) {
        if (typeof transformer.span !== 'function') continue;
        const replacement = transformer.span.call(
          context, tokenNode, lineIndex + 1, column, lineNode, token
        );
        if (replacement) tokenNode = replacement;
      }
      lineNode.children.push(tokenNode);
      column += token.content.length;
    }
    let finalLine = lineNode;
    for (const transformer of transformers) {
      if (typeof transformer.line !== 'function') continue;
      const replacement = transformer.line.call(context, finalLine, lineIndex + 1);
      if (replacement) finalLine = replacement;
    }
    state.lines.push(finalLine);
    codeChildren.push(finalLine);
  }
  for (const transformer of transformers) {
    if (typeof transformer.code !== 'function') continue;
    const replacement = transformer.code.call(context, state.code);
    if (replacement) state.code = replacement;
  }
  state.pre.children.push(state.code);
  for (const transformer of transformers) {
    if (typeof transformer.pre !== 'function') continue;
    const replacement = transformer.pre.call(context, state.pre);
    if (replacement) state.pre = replacement;
  }
  state.root = { type: 'root', children: [state.pre] };
  let finalRoot = state.root;
  for (const transformer of transformers) {
    if (typeof transformer.root !== 'function') continue;
    const replacement = transformer.root.call(context, finalRoot);
    if (replacement) finalRoot = replacement;
  }
  return { root: finalRoot, context, transformers };
}

function multiThemeClassName(entries) {
  return `shiki-themes ${entries.map(([, record]) => record.name).join(' ')}`;
}

function multiThemeRootColor(entries, property, options) {
  const defaultColor = options.defaultColor === undefined ? 'light' : options.defaultColor;
  const prefix = options.cssVariablePrefix === undefined ? '--shiki-' : options.cssVariablePrefix;
  const colorsRendering = options.colorsRendering === undefined ? 'css-vars' : options.colorsRendering;
  const values = entries.map(([color, record], index) => {
    const raw = property === 'bg' ? record.bg : record.fg;
    const value = raw || 'inherit';
    const cssVar = `${prefix}${color}${property === 'bg' ? '-bg' : ''}:${value}`;
    if (index === 0 && defaultColor) {
      if (defaultColor === 'light-dark()' && entries.length > 1) {
        const lightIndex = entries.findIndex(([key]) => key === 'light');
        const darkIndex = entries.findIndex(([key]) => key === 'dark');
        if (lightIndex === -1 || darkIndex === -1) {
          throw new ValidationError(
            'defaultColor "light-dark()" requires both light and dark themes in themes'
          );
        }
        const lightValue = (property === 'bg' ? entries[lightIndex][1].bg : entries[lightIndex][1].fg) || 'inherit';
        const darkValue = (property === 'bg' ? entries[darkIndex][1].bg : entries[darkIndex][1].fg) || 'inherit';
        return `light-dark(${lightValue}, ${darkValue});${cssVar}`;
      }
      return value;
    }
    if (colorsRendering === 'css-vars') return cssVar;
    return null;
  });
  return values.filter(Boolean).join(';');
}

function mergeMultiThemeStyles(themeStyles, colors, options) {
  const defaultColor = options.defaultColor === undefined ? 'light' : options.defaultColor;
  const prefix = options.cssVariablePrefix === undefined ? '--shiki-' : options.cssVariablePrefix;
  const colorsRendering = options.colorsRendering === undefined ? 'css-vars' : options.colorsRendering;
  const styleKeys = [];
  for (const style of themeStyles) {
    for (const key of Object.keys(style || {})) {
      if (!styleKeys.includes(key)) styleKeys.push(key);
    }
  }
  const merged = {};
  if (styleKeys.length === 0) return merged;
  const isLightDark = defaultColor === 'light-dark()' && colors.length > 1;
  let lightIndex = -1;
  let darkIndex = -1;
  if (isLightDark) {
    lightIndex = colors.indexOf('light');
    darkIndex = colors.indexOf('dark');
    if (lightIndex === -1 || darkIndex === -1) {
      throw new ValidationError(
        'defaultColor "light-dark()" requires both light and dark themes in themes'
      );
    }
  }
  for (let index = 0; index < colors.length; index += 1) {
    const current = themeStyles[index] || {};
    const variablePrefix = `${prefix}${colors[index]}`;
    for (const key of styleKeys) {
      const value = current[key] || 'inherit';
      if (index === 0 && defaultColor && (key === 'color' || key === 'background-color')) {
        if (isLightDark) {
          const lightValue = (themeStyles[lightIndex] || {})[key] || 'inherit';
          const darkValue = (themeStyles[darkIndex] || {})[key] || 'inherit';
          merged[key] = `light-dark(${lightValue}, ${darkValue})`;
          if (colorsRendering === 'css-vars') {
            merged[key === 'color' ? variablePrefix : `${variablePrefix}-bg`] = value;
          }
        } else {
          merged[key] = value;
        }
      } else if (colorsRendering === 'css-vars') {
        const variableKey = key === 'color'
          ? variablePrefix
          : key === 'background-color'
            ? `${variablePrefix}-bg`
            : `${variablePrefix}-${key}`;
        merged[variableKey] = value;
      }
    }
  }
  return merged;
}

function utf8SliceSpans(code, tokens) {
  const encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
  const bytes = encoder ? encoder.encode(code) : Buffer.from(code, 'utf8');
  const decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8') : null;
  return tokens.map((token) => {
    const slice = bytes.subarray(token.offset, token.offset + token.length);
    const content = decoder ? decoder.decode(slice) : Buffer.from(slice).toString('utf8');
    return {
      content,
      role: token.role,
      modifiers: token.modifiers || [],
      language: token.language,
      style: null,
    };
  });
}

function externalThemeMessage(value) {
  let label = 'value';
  if (typeof value === 'string') label = JSON.stringify(value.length > 64 ? `${value.slice(0, 61)}...` : value);
  else if (value && typeof value === 'object' && (value.name || value.id)) {
    label = JSON.stringify(value.name || value.id);
  }
  return (
    `theme ${label} is not a compiled semalume.theme artifact. ` +
    'Convert TextMate/VS Code/Prism themes with the themes bridge ' +
    '(themes/tools/import_tmtheme.rb, themes/tools/import_prism.rb) to a compiled ' +
    '.smlt.json theme artifact and pass it directly, or provide a themeBridge hook ' +
    '(a function or { importTheme }) that returns a compiled semalume.theme artifact.'
  );
}

class SemalumeHighlighter {
  constructor(options = {}) {
    if (!options || typeof options !== 'object' || Array.isArray(options)) {
      throw new TypeError('SemalumeHighlighter options must be an object');
    }
    this._loader = options.loader || null;
    this._themeBridge = options.themeBridge || null;
    this._languages = new Map();
    this._languageIndex = new Map();
    this._languageAliases = new Map();
    this._themes = new Map();
    this._themeIndex = new Map();
    this._themeNameAliases = new Map();
    this._pendingThemeValues = new Map();
    this._bridgedThemeObjects = new WeakMap();
    this._bridgedThemeStrings = new Map();
    this._parsedThemeCache = new Map();
    this._themeObjectCache = new WeakMap();
    this._vocabularyText = normalizeVocabulary(options.vocabulary);
    this._profileText = normalizeProfile(options.profile);
    this._preload = { languages: [], themes: [] };
    this._defaultThemeOption = undefined;
    this._defaultThemeRecord = null;
    this._defaultThemeConfigured = false;
    this._disposed = false;

    if (options.aliases && typeof options.aliases === 'object' && !Array.isArray(options.aliases)) {
      for (const [alias, target] of Object.entries(options.aliases)) {
        if (typeof target !== 'string') {
          throw new ValidationError(`alias ${JSON.stringify(alias)} must target a language id string`);
        }
        this._languageAliases.set(normalizeKey(alias), target);
      }
    }

    if (options.runtime) {
      const declared = options.language || options.runtime.language;
      const runtimeLanguage =
        declared && declared !== 'language' ? declared : options.lang || declared || 'language';
      this.registerLanguage(runtimeLanguage, options.runtime);
    }
    if (
      options.grammarJson !== undefined ||
      options.classificationJson !== undefined ||
      options.grammar !== undefined ||
      options.classification !== undefined
    ) {
      this.registerLanguage(options.language || options.lang || 'language', options);
    }
    for (const mapOption of [options.runtimes, options.languages]) {
      if (mapOption && typeof mapOption === 'object' && !Array.isArray(mapOption)) {
        for (const [id, source] of Object.entries(mapOption)) {
          this.registerLanguage(id, source);
        }
      }
    }

    const themesOption = options.themes;
    if (Array.isArray(themesOption)) {
      for (const item of themesOption) this._ingestThemeOption(item, undefined);
    } else if (themesOption && typeof themesOption === 'object' && !this._looksLikeThemeValue(themesOption)) {
      for (const [name, value] of Object.entries(themesOption)) {
        this._ingestThemeOption(value, name);
      }
    } else if (themesOption !== undefined) {
      this._ingestThemeOption(themesOption, undefined);
    }

    if (options.theme !== undefined) {
      if (options.theme === null || options.theme === false || options.theme === 'none') {
        this._defaultThemeConfigured = true;
        this._defaultThemeRecord = null;
        this._defaultThemeOption = undefined;
      } else {
        const ingested = this._ingestThemeOption(options.theme, undefined);
        this._defaultThemeConfigured = true;
        if (ingested && ingested.record) {
          this._defaultThemeRecord = ingested.record;
          this._defaultThemeOption = undefined;
        } else {
          this._defaultThemeOption = options.theme;
        }
      }
    }

    const langsOption = options.langs;
    if (Array.isArray(langsOption)) {
      for (const item of langsOption) {
        if (typeof item === 'string') this._preload.languages.push(item);
        else this.registerLanguage(item && (item.id || item.language || 'language'), item);
      }
    } else if (langsOption !== undefined) {
      if (typeof langsOption === 'string') this._preload.languages.push(langsOption);
      else if (langsOption && typeof langsOption === 'object') {
        for (const [id, source] of Object.entries(langsOption)) this.registerLanguage(id, source);
      }
    }

    if (
      this._defaultThemeOption === undefined &&
      this._defaultThemeRecord === null &&
      this._preload.themes.length > 0
    ) {
      this._defaultThemeOption = this._preload.themes[0];
    }
  }

  _assertLive() {
    if (this._disposed) throw new ValidationError('highlighter has been disposed');
  }

  _setVocabulary(text) {
    if (typeof text === 'string' && text.length > 0 && !this._vocabularyText) {
      this._vocabularyText = text;
    }
  }

  // ---------------------------------------------------------------- languages

  registerLanguage(target, source, options = {}) {
    this._assertLive();
    let id = typeof target === 'string' ? target : null;
    let runtime = null;
    const aliases = [];
    if (isRuntimeLike(source)) {
      runtime = source;
      if (!id) id = source.language || 'language';
    } else if (source && typeof source === 'object' && isRuntimeLike(source.runtime)) {
      const handle = source;
      runtime = handle.runtime;
      if (!id) id = handle.language || handle.id || (handle.package && handle.package.id);
      const pkg = handle.package;
      if (pkg && Array.isArray(pkg.aliases)) aliases.push(...pkg.aliases);
      if (Array.isArray(handle.aliases)) aliases.push(...handle.aliases);
      if (handle.vocabulary && typeof handle.vocabulary === 'object' && typeof handle.vocabulary.text === 'string') {
        this._setVocabulary(handle.vocabulary.text);
      }
    } else if (source && typeof source === 'object') {
      const spec = source;
      if (!id) id = spec.language || spec.id || 'language';
      const grammarJson =
        spec.grammarJson !== undefined
          ? spec.grammarJson
          : spec.grammar !== undefined
            ? spec.grammar
            : spec.grammarText;
      const classificationJson =
        spec.classificationJson !== undefined
          ? spec.classificationJson
          : spec.classification !== undefined
            ? spec.classification
            : spec.classificationText;
      if (typeof grammarJson !== 'string' || typeof classificationJson !== 'string') {
        throw new ValidationError(
          `language ${JSON.stringify(id)} source requires grammarJson and classificationJson strings`
        );
      }
      const Runtime = require('./index.js').Runtime;
      runtime = new Runtime(
        grammarJson,
        classificationJson,
        spec.language || id,
        Array.isArray(spec.embedded) ? spec.embedded : undefined,
        spec.compiledPlanJson
      );
      if (Array.isArray(spec.aliases)) aliases.push(...spec.aliases);
    } else {
      throw new ValidationError(`invalid language source for ${JSON.stringify(id || target)}`);
    }
    if (!id || typeof id !== 'string') throw new ValidationError('language id must be a non-empty string');
    if (Array.isArray(options.aliases)) aliases.push(...options.aliases);
    const entry = {
      id,
      language: id,
      runtime,
      aliases: Array.from(new Set(aliases.filter((alias) => typeof alias === 'string' && alias.length > 0))),
    };
    this._languages.set(id, entry);
    this._languageIndex.set(normalizeKey(id), entry);
    for (const alias of entry.aliases) this._languageIndex.set(normalizeKey(alias), entry);
    return entry;
  }

  resolveLanguage(token) {
    if (token === undefined || token === null) return null;
    const raw = String(token).trim();
    if (raw.length === 0) return null;
    const key = normalizeKey(raw);
    if (PLAINTEXT_ALIASES.has(key)) {
      return { id: 'text', language: 'text', plaintext: true, runtime: null, entry: null };
    }
    const aliasTarget = this._languageAliases.get(key);
    if (aliasTarget !== undefined) {
      const entry = this._languages.get(aliasTarget) || this._languageIndex.get(normalizeKey(aliasTarget));
      if (entry) {
        return { id: entry.id, language: entry.id, plaintext: false, runtime: entry.runtime, entry };
      }
    }
    const direct = this._languageIndex.get(key);
    if (direct) {
      return { id: direct.id, language: direct.id, plaintext: false, runtime: direct.runtime, entry: direct };
    }
    const builtin = BUILTIN_LANGUAGE_ALIASES[key];
    if (builtin !== undefined) {
      const entry = this._languages.get(builtin) || this._languageIndex.get(normalizeKey(builtin));
      if (entry) {
        return { id: entry.id, language: entry.id, plaintext: false, runtime: entry.runtime, entry };
      }
    }
    return null;
  }

  hasLanguage(token) {
    return this.resolveLanguage(token) !== null;
  }

  getLoadedLanguages() {
    return Array.from(this._languages.keys()).sort();
  }

  async loadLanguage(input) {
    this._assertLive();
    if (Array.isArray(input)) {
      let last = null;
      for (const item of input) last = await this.loadLanguage(item);
      return last;
    }
    if (input && typeof input === 'object') {
      const entry = this.registerLanguage(input.id || input.language || 'language', input);
      return entry.id;
    }
    const token = String(input);
    const resolved = this.resolveLanguage(token);
    if (resolved) return resolved.id;
    if (this._loader) {
      let handle;
      if (typeof this._loader.loadLanguage === 'function') {
        handle = await this._loader.loadLanguage(token);
      } else if (typeof this._loader.loadGrammar === 'function') {
        handle = await this._loader.loadGrammar(token);
      } else {
        throw new ValidationError('loader does not support loadLanguage() or loadGrammar()');
      }
      if (!handle || typeof handle !== 'object') {
        throw new ValidationError(`loader returned no language handle for ${JSON.stringify(token)}`);
      }
      const id = handle.language || handle.id || token;
      const entry = this.registerLanguage(id, handle, { aliases: [token] });
      this._languageAliases.set(normalizeKey(token), entry.id);
      if (!this._vocabularyText && handle.vocabulary && typeof handle.vocabulary.text === 'string') {
        this._setVocabulary(handle.vocabulary.text);
      }
      return entry.id;
    }
    throw new NotFoundError(
      `language ${JSON.stringify(token)} is not loaded; pass runtime/languages or a loader, ` +
        `or populate the highlighter with loadLanguage() first`
    );
  }

  async _ensureLanguageReady(token) {
    const resolved = this.resolveLanguage(token);
    if (resolved) return resolved;
    if (this._loader) {
      const id = await this.loadLanguage(token);
      const loaded = this.resolveLanguage(id) || this.resolveLanguage(token);
      if (loaded) return loaded;
    }
    throw new NotFoundError(
      `language ${JSON.stringify(token)} is not loaded; loaded languages: ` +
        `${this.getLoadedLanguages().join(', ') || 'none'}`
    );
  }

  // ------------------------------------------------------------------- themes

  _looksLikeThemeValue(value) {
    if (!value || typeof value !== 'object') return false;
    if (typeof value.text === 'string') return true;
    if (isSemalumeTheme(value)) return true;
    if (typeof value.semalumeTheme === 'string') return false;
    // A raw theme artifact or an external (Shiki/TextMate) theme object has
    // theme-shaped keys; a name -> theme map does not.
    return Boolean(
      value.name !== undefined ||
        value.type !== undefined ||
        value.tokenColors !== undefined ||
        value.colors !== undefined ||
        value.selectors !== undefined ||
        value.base !== undefined
    );
  }

  _registerThemeRecord(name, text, parsed) {
    const id = parsed.id || parsed.name || name || 'semalume-theme';
    const display = name || parsed.name || parsed.id || 'semalume-theme';
    const colors = themeColors(parsed);
    const record = {
      key: display,
      name: display,
      id,
      text,
      parsed,
      fg: colors.fg,
      bg: colors.bg,
      themeClassName: themeClassNameFromId(id || display),
      rootStyle: rootStyleFor(colors.fg, colors.bg),
    };
    this._themes.set(display, record);
    this._themeIndex.set(normalizeKey(display), record);
    this._themeIndex.set(normalizeKey(id), record);
    if (parsed.name) this._themeIndex.set(normalizeKey(parsed.name), record);
    if (name) this._themeIndex.set(normalizeKey(name), record);
    if (!this._defaultThemeConfigured && !this._defaultThemeRecord && this._defaultThemeOption === undefined) {
      this._defaultThemeRecord = record;
    }
    return record;
  }

  _parseSemalumeThemeText(text, name) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      throw new ValidationError(`invalid theme JSON: ${error.message}`);
    }
    if (!isSemalumeTheme(parsed)) return null;
    return this._registerThemeRecord(name, text, parsed);
  }

  _ingestThemeOption(value, name) {
    if (value === undefined || value === null || value === false || value === 'none') return null;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed.length === 0) return null;
      if (trimmed.startsWith('{')) {
        const cached = this._parsedThemeCache.get(trimmed);
        if (cached) {
          if (name !== undefined && normalizeKey(name) !== normalizeKey(cached.name)) {
            this._themes.set(name, cached);
            this._themeIndex.set(normalizeKey(name), cached);
          }
          return { type: 'record', record: cached };
        }
        const record = this._parseSemalumeThemeText(trimmed, name);
        if (record) {
          this._parsedThemeCache.set(trimmed, record);
          return { type: 'record', record };
        }
        return { type: 'external', value };
      }
      if (this._isNameLikeThemeString(trimmed)) {
        if (name !== undefined && normalizeKey(name) !== normalizeKey(trimmed)) {
          this._themeNameAliases.set(normalizeKey(name), trimmed);
        }
        if (!this._preload.themes.includes(trimmed)) this._preload.themes.push(trimmed);
        return { type: 'name', name: trimmed };
      }
      return { type: 'external', value };
    }
    if (typeof value === 'object') {
      if (typeof value.text === 'string' && (value.kind === 'theme' || value.parsed || value.text.trim().startsWith('{'))) {
        const trimmed = value.text.trim();
        if (trimmed.startsWith('{')) {
          const cached = this._parsedThemeCache.get(trimmed);
          if (cached) return { type: 'record', record: cached };
          const record = this._parseSemalumeThemeText(value.text, name || value.id || value.name);
          if (record) {
            this._parsedThemeCache.set(trimmed, record);
            return { type: 'record', record };
          }
          return { type: 'external', value: value.text };
        }
        return { type: 'external', value: value.text };
      }
      if (isSemalumeTheme(value)) {
        const cached = this._themeObjectCache.get(value);
        if (cached) return { type: 'record', record: cached };
        const record = this._registerThemeRecord(name || value.name || value.id, JSON.stringify(value), value);
        this._themeObjectCache.set(value, record);
        return { type: 'record', record };
      }
      const label = name || value.name || value.id;
      if (label !== undefined) this._pendingThemeValues.set(label, value);
      return { type: 'external', value };
    }
    throw new ValidationError('theme must be a compiled semalume.theme artifact, JSON text, or theme name');
  }

  _isNameLikeThemeString(text) {
    if (text.includes('\n') || text.includes('<') || text.includes('{') || text.includes('}')) return false;
    return text.length <= 128;
  }

  _findRegisteredTheme(name) {
    const key = normalizeKey(name);
    return this._themeIndex.get(key) || this._themes.get(name) || null;
  }

  _callThemeBridge(value, name) {
    const bridge = this._themeBridge;
    if (!bridge) return undefined;
    let fn;
    if (typeof bridge === 'function') fn = bridge;
    else if (typeof bridge.importTheme === 'function') fn = (input, context) => bridge.importTheme(input, context);
    else if (typeof bridge.convertTheme === 'function') fn = (input, context) => bridge.convertTheme(input, context);
    if (!fn) {
      throw new ValidationError('themeBridge must be a function or expose importTheme()');
    }
    return fn(value, { name, highlighter: this });
  }

  _recordFromBridgeResult(result, name) {
    if (result === undefined || result === null) {
      throw new ValidationError('themeBridge returned no theme; expected a compiled semalume.theme artifact');
    }
    if (typeof result === 'string') {
      const trimmed = result.trim();
      if (!trimmed.startsWith('{')) {
        throw new ValidationError('themeBridge must return a compiled semalume.theme artifact (object or JSON string)');
      }
      const record = this._parseSemalumeThemeText(result, name);
      if (!record) {
        throw new ValidationError('themeBridge returned JSON that is not a semalume.theme artifact');
      }
      return record;
    }
    if (typeof result === 'object') {
      if (typeof result.text === 'string') {
        const record = this._parseSemalumeThemeText(result.text, name || result.id || result.name);
        if (record) return record;
      }
      if (isSemalumeTheme(result)) {
        return this._registerThemeRecord(name || result.name || result.id, JSON.stringify(result), result);
      }
    }
    throw new ValidationError('themeBridge must return a compiled semalume.theme artifact (object or JSON string)');
  }

  _resolveExternalThemeSync(value, name) {
    const cacheKeyObject = typeof value === 'object' && value !== null ? value : null;
    if (cacheKeyObject) {
      const cached = this._bridgedThemeObjects.get(cacheKeyObject);
      if (cached) return cached;
    } else {
      const cached = this._bridgedThemeStrings.get(String(value));
      if (cached) return cached;
    }
    if (!this._themeBridge) throw new ValidationError(externalThemeMessage(value));
    const result = this._callThemeBridge(value, name);
    if (result && typeof result.then === 'function') {
      throw new ValidationError(
        'themeBridge returned a Promise; use the async API (codeToHtml, codeToTokens, createHighlighter, loadTheme)'
      );
    }
    const record = this._recordFromBridgeResult(result, name);
    if (cacheKeyObject) this._bridgedThemeObjects.set(cacheKeyObject, record);
    else this._bridgedThemeStrings.set(String(value), record);
    return record;
  }

  async _resolveExternalThemeAsync(value, name) {
    const cacheKeyObject = typeof value === 'object' && value !== null ? value : null;
    if (cacheKeyObject) {
      const cached = this._bridgedThemeObjects.get(cacheKeyObject);
      if (cached) return cached;
    } else {
      const cached = this._bridgedThemeStrings.get(String(value));
      if (cached) return cached;
    }
    if (!this._themeBridge) throw new ValidationError(externalThemeMessage(value));
    let result = this._callThemeBridge(value, name);
    if (result && typeof result.then === 'function') result = await result;
    const record = this._recordFromBridgeResult(result, name);
    if (cacheKeyObject) this._bridgedThemeObjects.set(cacheKeyObject, record);
    else this._bridgedThemeStrings.set(String(value), record);
    return record;
  }

  _resolveThemeOptionSync(value) {
    if (value === undefined) {
      if (this._defaultThemeOption !== undefined) return this._resolveThemeOptionSync(this._defaultThemeOption);
      if (this._defaultThemeConfigured || this._defaultThemeRecord) return this._defaultThemeRecord;
      throw new ValidationError(
        'no theme specified; pass theme or create the highlighter with a theme/themes or loader'
      );
    }
    if (value === null || value === false || value === 'none') return null;
    if (value && typeof value === 'object' && value.__semalumeThemeRecord === true) return value;
    const ingested = this._ingestThemeOption(value, undefined);
    if (ingested && ingested.type === 'record') return ingested.record;
    if (ingested && ingested.type === 'name') {
      const name = ingested.name;
      const record = this._findRegisteredTheme(name);
      if (record) return record;
      if (this._themeNameAliases.has(normalizeKey(name))) {
        return this._resolveThemeOptionSync(this._themeNameAliases.get(normalizeKey(name)));
      }
      if (this._pendingThemeValues.has(name)) {
        return this._resolveExternalThemeSync(this._pendingThemeValues.get(name), name);
      }
      if (this._loader) {
        throw new ValidationError(
          `theme ${JSON.stringify(name)} is not loaded; await highlighter.loadTheme(${JSON.stringify(name)}) ` +
            'or use the async API (codeToHtml/codeToTokens)'
        );
      }
      throw new ValidationError(
        `theme ${JSON.stringify(name)} is not loaded; loaded themes: ${this.getLoadedThemes().join(', ') || 'none'}`
      );
    }
    return this._resolveExternalThemeSync(ingested ? ingested.value : value, undefined);
  }

  async _resolveThemeOptionAsync(value) {
    if (value === undefined) {
      if (this._defaultThemeOption !== undefined) return this._resolveThemeOptionAsync(this._defaultThemeOption);
      if (this._defaultThemeConfigured || this._defaultThemeRecord) return this._defaultThemeRecord;
      throw new ValidationError(
        'no theme specified; pass theme or create the highlighter with a theme/themes or loader'
      );
    }
    if (value === null || value === false || value === 'none') return null;
    const ingested = this._ingestThemeOption(value, undefined);
    if (ingested && ingested.type === 'record') return ingested.record;
    if (ingested && ingested.type === 'name') {
      const name = ingested.name;
      const record = this._findRegisteredTheme(name);
      if (record) return record;
      if (this._themeNameAliases.has(normalizeKey(name))) {
        return this._resolveThemeOptionAsync(this._themeNameAliases.get(normalizeKey(name)));
      }
      if (this._pendingThemeValues.has(name)) {
        return this._resolveExternalThemeAsync(this._pendingThemeValues.get(name), name);
      }
      if (this._loader) {
        const loaded = await this.loadTheme(name);
        if (loaded) return loaded;
      }
      if (this._themeBridge) return this._resolveExternalThemeAsync(name, name);
      throw new ValidationError(
        `theme ${JSON.stringify(name)} is not loaded; loaded themes: ${this.getLoadedThemes().join(', ') || 'none'}`
      );
    }
    return this._resolveExternalThemeAsync(ingested ? ingested.value : value, undefined);
  }

  registerTheme(name, source) {
    this._assertLive();
    if (typeof source === 'string') {
      const trimmed = source.trim();
      if (trimmed.startsWith('{')) {
        const record = this._parseSemalumeThemeText(source, name);
        if (record) return record;
        return this._resolveExternalThemeSync(source, name);
      }
      if (this._isNameLikeThemeString(trimmed)) {
        const record = this._findRegisteredTheme(trimmed);
        if (record) {
          if (name !== undefined) {
            this._themes.set(name, record);
            this._themeIndex.set(normalizeKey(name), record);
          }
          return record;
        }
      }
      return this._resolveThemeOptionSync(source);
    }
    if (source && typeof source === 'object') {
      if (typeof source.text === 'string') {
        return this._resolveThemeOptionSync(source);
      }
      if (isSemalumeTheme(source)) {
        return this._registerThemeRecord(name || source.name || source.id, JSON.stringify(source), source);
      }
    }
    const record = this._resolveExternalThemeSync(source, name);
    if (name !== undefined) {
      this._themes.set(name, record);
      this._themeIndex.set(normalizeKey(name), record);
    }
    return record;
  }

  async loadTheme(input) {
    this._assertLive();
    if (Array.isArray(input)) {
      let last = null;
      for (const item of input) last = await this.loadTheme(item);
      return last;
    }
    if (input === undefined || input === null) return null;
    if (typeof input === 'string') {
      const trimmed = input.trim();
      if (trimmed.startsWith('{')) return this._resolveThemeOptionAsync(input);
      const record = this._findRegisteredTheme(trimmed);
      if (record) return record;
      if (this._themeNameAliases.has(normalizeKey(trimmed))) {
        return this.loadTheme(this._themeNameAliases.get(normalizeKey(trimmed)));
      }
      if (this._pendingThemeValues.has(trimmed)) {
        return this._resolveExternalThemeAsync(this._pendingThemeValues.get(trimmed), trimmed);
      }
      if (this._loader) {
        if (typeof this._loader.loadTheme !== 'function') {
          throw new ValidationError('loader does not support loadTheme()');
        }
        const handle = await this._loader.loadTheme(trimmed);
        if (!handle || typeof handle !== 'object' || typeof handle.text !== 'string') {
          throw new ValidationError(`loader returned no theme handle for ${JSON.stringify(trimmed)}`);
        }
        const name = handle.id || trimmed;
        let record = this._parseSemalumeThemeText(handle.text, name);
        if (!record) {
          if (!this._themeBridge) throw new ValidationError(externalThemeMessage(handle.text));
          record = await this._resolveExternalThemeAsync(handle.text, name);
        }
        this._themeIndex.set(normalizeKey(trimmed), record);
        if (!this._defaultThemeRecord && this._defaultThemeOption === undefined && !this._defaultThemeConfigured) {
          this._defaultThemeRecord = record;
        }
        return record;
      }
      if (this._themeBridge) return this._resolveExternalThemeAsync(trimmed, trimmed);
      throw new ValidationError(
        `theme ${JSON.stringify(trimmed)} is not available; loaded themes: ${this.getLoadedThemes().join(', ') || 'none'}`
      );
    }
    if (typeof input === 'object') {
      const ingested = this._ingestThemeOption(input, input.name || input.id);
      if (ingested && ingested.type === 'record') return ingested.record;
      if (ingested && ingested.type === 'external') {
        return this._resolveExternalThemeAsync(ingested.value, input.name || input.id);
      }
      return this.loadTheme(String(input));
    }
    throw new ValidationError('loadTheme expects a theme name, artifact, or handle');
  }

  setTheme(name) {
    this._assertLive();
    const record = this._resolveThemeOptionSync(name);
    this._defaultThemeRecord = record;
    this._defaultThemeOption = undefined;
    this._defaultThemeConfigured = true;
    return record;
  }

  getTheme(name) {
    if (name === undefined) {
      if (this._defaultThemeRecord) return this._defaultThemeRecord.parsed;
      return null;
    }
    const record = this._findRegisteredTheme(name);
    return record ? record.parsed : null;
  }

  getLoadedThemes() {
    const names = new Set();
    for (const record of this._themes.values()) {
      names.add(record.name);
      names.add(record.id);
    }
    return Array.from(names).sort();
  }

  dispose() {
    this._disposed = true;
    this._languages.clear();
    this._languageIndex.clear();
    this._themes.clear();
    this._themeIndex.clear();
    this._pendingThemeValues.clear();
    this._bridgedThemeStrings.clear();
    this._parsedThemeCache.clear();
    this._defaultThemeRecord = null;
    this._defaultThemeOption = undefined;
    this._defaultThemeConfigured = false;
  }

  // -------------------------------------------------------------- highlighting

  _prepareThemeSync(themeValue) {
    if (themeValue === undefined) return this._resolveThemeOptionSync(undefined);
    return this._resolveThemeOptionSync(themeValue);
  }

  _isMultiThemeOptions(opts) {
    return Boolean(
      opts &&
        opts.themes !== undefined &&
        opts.theme === undefined &&
        opts._themeRecord === undefined &&
        opts._themeRecords === undefined &&
        isPlainObject(opts.themes) &&
        !this._looksLikeThemeValue(opts.themes)
    );
  }

  _resolveThemesSync(opts) {
    if (opts._themeRecords !== undefined) return { themeRecords: opts._themeRecords };
    if (opts._themeRecord !== undefined) return { themeRecord: opts._themeRecord };
    if (this._isMultiThemeOptions(opts)) {
      const entries = Object.entries(opts.themes);
      if (entries.length === 0) throw new ValidationError('themes must contain at least one theme');
      const records = {};
      for (const [color, value] of entries) records[color] = this._resolveThemeOptionSync(value);
      return { themeRecords: records };
    }
    return {
      themeRecord: this._prepareThemeSync(
        Object.prototype.hasOwnProperty.call(opts, 'theme') ? opts.theme : undefined
      ),
    };
  }

  async _prepareOptionsAsync(options) {
    const opts = { ...(options || {}) };
    const langToken = opts.lang !== undefined ? opts.lang : opts.language;
    const resolved = await this._ensureLanguageReady(langToken === undefined ? 'text' : langToken);
    opts.lang = resolved.id;
    if (opts._themeRecord === undefined && opts._themeRecords === undefined) {
      if (this._isMultiThemeOptions(opts)) {
        const entries = Object.entries(opts.themes);
        if (entries.length === 0) throw new ValidationError('themes must contain at least one theme');
        const records = {};
        for (const [color, value] of entries) records[color] = await this._resolveThemeOptionAsync(value);
        opts._themeRecords = records;
      } else {
        const hasTheme = Object.prototype.hasOwnProperty.call(opts, 'theme');
        opts._themeRecord = await this._resolveThemeOptionAsync(hasTheme ? opts.theme : undefined);
      }
    }
    return opts;
  }

  _spansForTheme(code, resolved, themeRecord, vocabularyText, profileText, entry) {
    const runtime = resolved.runtime;
    let spans;
    let diagnostics;
    if (themeRecord && vocabularyText) {
      const presentation = JSON.parse(
        runtime.presentJson(code, themeRecord.text, vocabularyText, profileText, entry)
      );
      spans = (presentation.spans || []).map((span) => ({
        content: span.text,
        role: span.role,
        modifiers: span.modifiers || [],
        language: span.language,
        style: span.style || null,
      }));
    } else {
      const stream = runtime.tokenize(code, entry);
      diagnostics = (stream.diagnostics || []).map((diagnostic) => ({
        code: diagnostic.code,
        severity: diagnostic.severity,
        message: diagnostic.message,
      }));
      spans = utf8SliceSpans(code, stream.tokens);
    }
    return { spans, diagnostics };
  }

  _tokensForSingleTheme(code, resolved, opts, themeRecord, vocabularyText, profileText, entry) {
    const themeName = themeRecord ? themeRecord.name : undefined;
    const themeId = themeRecord ? themeRecord.id : undefined;
    const themeClassName = themeRecord ? themeRecord.themeClassName : undefined;
    const rootStyle = themeRecord ? themeRecord.rootStyle : '';
    const fg = themeRecord ? themeRecord.fg : undefined;
    const bg = themeRecord ? themeRecord.bg : undefined;

    if (resolved.plaintext) {
      const lines = splitPlaintextLines(code);
      return {
        lang: 'text',
        language: 'text',
        plaintext: true,
        tokens: lines,
        flatTokens: flattenTokenLines(lines),
        fg,
        bg,
        themeName,
        themeId,
        themeClassName,
        rootStyle,
        theme: themeRecord ? themeRecord.parsed : null,
      };
    }

    const { spans, diagnostics } = this._spansForTheme(
      code, resolved, themeRecord, vocabularyText, profileText, entry
    );
    const classPrefix =
      (themeRecord &&
        themeRecord.parsed &&
        themeRecord.parsed.media &&
        themeRecord.parsed.media.html &&
        themeRecord.parsed.media.html.class_prefix) ||
      'sl-';
    const lines = spansToLines(spans, code, {
      rootBg: bg,
      classPrefix,
      includeClasses: Boolean(themeRecord),
    });
    const result = {
      lang: resolved.id,
      language: resolved.id,
      plaintext: false,
      tokens: lines,
      flatTokens: flattenTokenLines(lines),
      fg,
      bg,
      themeName,
      themeId,
      themeClassName,
      rootStyle,
      theme: themeRecord ? themeRecord.parsed : null,
    };
    if (diagnostics !== undefined) result.diagnostics = diagnostics;
    return result;
  }

  _tokensForMultiTheme(code, resolved, opts, themeRecords, vocabularyText, profileText, entry) {
    const entries = Object.entries(themeRecords || {});
    if (entries.length === 0) throw new ValidationError('themes must contain at least one theme');
    for (const [color, record] of entries) {
      if (!record) throw new ValidationError(`theme ${JSON.stringify(color)} resolved to none`);
    }
    const colors = entries.map(([color]) => color);
    const defaultColor = opts.defaultColor === undefined ? 'light' : opts.defaultColor;
    if (
      defaultColor &&
      defaultColor !== 'light-dark()' &&
      !Object.prototype.hasOwnProperty.call(themeRecords, defaultColor)
    ) {
      throw new ValidationError(
        `defaultColor ${JSON.stringify(defaultColor)} is not present in themes`
      );
    }
    if (
      opts.colorsRendering !== undefined &&
      opts.colorsRendering !== 'css-vars' &&
      opts.colorsRendering !== 'none'
    ) {
      throw new ValidationError('colorsRendering must be "css-vars" or "none"');
    }

    const fg = multiThemeRootColor(entries, 'fg', opts);
    const bg = multiThemeRootColor(entries, 'bg', opts);
    const rootStyle = defaultColor ? `background-color:${bg};color:${fg}` : [fg, bg].join(';');
    const themeName = multiThemeClassName(entries);
    const parsedThemes = Object.fromEntries(entries.map(([color, record]) => [color, record.parsed]));

    if (resolved.plaintext) {
      const lines = splitPlaintextLines(code);
      return {
        lang: 'text',
        language: 'text',
        plaintext: true,
        tokens: lines,
        flatTokens: flattenTokenLines(lines),
        fg,
        bg,
        themeName,
        themeId: undefined,
        themeClassName: themeName,
        rootStyle,
        theme: null,
        themes: parsedThemes,
      };
    }

    const perTheme = entries.map(([color, record]) => {
      const { spans, diagnostics } = this._spansForTheme(
        code, resolved, record, vocabularyText, profileText, entry
      );
      const classPrefix =
        (record.parsed &&
          record.parsed.media &&
          record.parsed.media.html &&
          record.parsed.media.html.class_prefix) ||
        'sl-';
      const lines = spansToLines(spans, code, {
        rootBg: record.bg,
        classPrefix,
        includeClasses: true,
      });
      return { color, record, lines, diagnostics };
    });
    const baseLines = perTheme[0].lines;
    const mergedLines = baseLines.map((baseLine, lineIndex) => baseLine.map((token, tokenIndex) => {
      const themeStyles = perTheme.map(({ lines }) => {
        const line = lines[lineIndex];
        const other = line ? line[tokenIndex] : undefined;
        if (!other || other.content !== token.content || other.offset !== token.offset) {
          throw new ValidationError('multi-theme token streams disagree across themes');
        }
        return other.htmlStyle || {};
      });
      return { ...token, htmlStyle: mergeMultiThemeStyles(themeStyles, colors, opts) };
    }));
    const result = {
      lang: resolved.id,
      language: resolved.id,
      plaintext: false,
      tokens: mergedLines,
      flatTokens: flattenTokenLines(mergedLines),
      fg,
      bg,
      themeName,
      themeId: undefined,
      themeClassName: themeName,
      rootStyle,
      theme: null,
      themes: parsedThemes,
    };
    if (perTheme[0].diagnostics !== undefined) result.diagnostics = perTheme[0].diagnostics;
    return result;
  }

  codeToTokensSync(code, options = {}) {
    this._assertLive();
    if (typeof code !== 'string') throw new TypeError('code must be a string');
    const opts = { ...(options || {}) };
    const langToken = opts.lang !== undefined ? opts.lang : opts.language;
    const effectiveToken = langToken === undefined ? 'text' : langToken;
    const resolved = this.resolveLanguage(effectiveToken);
    if (!resolved) {
      throw new NotFoundError(
        `language ${JSON.stringify(effectiveToken)} is not loaded; loaded languages: ` +
          `${this.getLoadedLanguages().join(', ') || 'none'}`
      );
    }
    const { themeRecord, themeRecords } = this._resolveThemesSync(opts);
    const vocabularyText =
      opts.vocabulary !== undefined ? normalizeVocabulary(opts.vocabulary) : this._vocabularyText;
    const profileText = opts.profile !== undefined ? normalizeProfile(opts.profile) : this._profileText;
    const entry = opts.entry;
    const transformers = transformersFor(this, opts);
    let inputCode = code;
    const transformerOptions = { ...opts, lang: resolved.id };
    if (transformers.length > 0) {
      const state = { source: inputCode, tokens: [], root: null, pre: null, code: null, lines: [] };
      const context = createTransformerContext({
        state, options: transformerOptions, highlighter: this,
      });
      for (const transformer of transformers) {
        if (typeof transformer.preprocess !== 'function') continue;
        const transformed = transformer.preprocess.call(context, inputCode, transformerOptions);
        if (typeof transformed === 'string') inputCode = transformed;
      }
      state.source = inputCode;
    }
    let result;
    if (themeRecords !== undefined) {
      result = this._tokensForMultiTheme(
        inputCode, resolved, opts, themeRecords, vocabularyText, profileText, entry
      );
    } else {
      result = this._tokensForSingleTheme(
        inputCode, resolved, opts, themeRecord, vocabularyText, profileText, entry
      );
    }
    Object.defineProperty(result, '_source', {
      value: inputCode,
      enumerable: false,
      configurable: true,
    });
    if (transformers.length > 0) {
      let tokens = result.tokens;
      const state = { source: inputCode, tokens, root: null, pre: null, code: null, lines: [] };
      const transformerContextOptions = {
        ...transformerOptions,
        themeName: result.themeName,
        fg: result.fg,
        bg: result.bg,
        rootStyle: result.rootStyle,
      };
      const context = createTransformerContext({
        state, options: transformerContextOptions, highlighter: this,
      });
      for (const transformer of transformers) {
        if (typeof transformer.tokens !== 'function') continue;
        const transformed = transformer.tokens.call(
          context, tokens, transformerContextOptions
        );
        if (Array.isArray(transformed)) {
          tokens = transformed;
          state.tokens = tokens;
        }
      }
      result.tokens = tokens;
      result.flatTokens = flattenTokenLines(tokens);
    }
    return result;
  }

  async codeToTokens(code, options = {}) {
    this._assertLive();
    const opts = await this._prepareOptionsAsync(options);
    return this.codeToTokensSync(code, opts);
  }

  async codeToTokensBase(code, options = {}) {
    const result = await this.codeToTokens(code, options);
    return result.tokens;
  }

  codeToHtmlSync(code, options = {}) {
    const result = this.codeToTokensSync(code, options);
    return renderResultHtml(this, result, options);
  }

  async codeToHtml(code, options = {}) {
    this._assertLive();
    const opts = await this._prepareOptionsAsync(options);
    const result = this.codeToTokensSync(code, opts);
    return renderResultHtml(this, result, opts);
  }

  themeCss(themeOption, options = {}) {
    this._assertLive();
    const themeRecord =
      themeOption === undefined
        ? this._resolveThemeOptionSync(undefined)
        : this._resolveThemeOptionSync(themeOption);
    if (!themeRecord) throw new ValidationError('themeCss requires a theme');
    const vocabularyText =
      options.vocabulary !== undefined ? normalizeVocabulary(options.vocabulary) : this._vocabularyText;
    if (!vocabularyText) {
      throw new ValidationError(
        'themeCss requires a vocabulary JSON document; pass vocabulary or load a language from a bundle/register'
      );
    }
    const profileText = options.profile !== undefined ? normalizeProfile(options.profile) : this._profileText;
    const Runtime = require('./index.js').Runtime;
    return Runtime.renderCss(themeRecord.text, vocabularyText, profileText);
  }
}

function renderTokenSpan(token, includeClasses) {
  const content = token.content;
  if (content.length === 0) return '';
  const styleString = styleStringFromHtmlStyle(token.htmlStyle);
  const classString =
    includeClasses && token.classes && token.classes.length > 0 ? token.classes.join(' ') : '';
  if (!styleString && !classString) return escapeHtmlText(content);
  let attrs = '';
  if (classString) attrs += ` class="${escapeHtmlAttr(classString)}"`;
  if (styleString) attrs += ` style="${escapeHtmlAttr(styleString)}"`;
  return `<span${attrs}>${escapeHtmlText(content)}</span>`;
}

function renderTokensHtmlLegacy(result, options = {}) {
  if (!result || !Array.isArray(result.tokens)) {
    throw new TypeError('renderTokensHtml expects a codeToTokens result');
  }
  const opts = options || {};
  const classes = ['shiki'];
  if (result.themeClassName) classes.push(result.themeClassName);
  let rootStyle = result.rootStyle || '';
  if (opts.rootStyle === false) rootStyle = '';
  else if (typeof opts.rootStyle === 'string') rootStyle = opts.rootStyle;
  let preAttrs = ` class="${escapeHtmlAttr(classes.join(' '))}"`;
  if (rootStyle) preAttrs += ` style="${escapeHtmlAttr(rootStyle)}"`;
  if (opts.tabindex !== false && opts.tabindex !== null) {
    const tabindex = opts.tabindex === undefined ? '0' : String(opts.tabindex);
    preAttrs += ` tabindex="${escapeHtmlAttr(tabindex)}"`;
  }
  const codeClass = opts.codeClass;
  const codeAttrs = codeClass ? ` class="${escapeHtmlAttr(String(codeClass))}"` : '';
  const includeClasses = opts.includeClasses !== false;
  const linesHtml = result.tokens
    .map((line) => `<span class="line">${line.map((token) => renderTokenSpan(token, includeClasses)).join('')}</span>`)
    .join('\n');
  return `<pre${preAttrs}><code${codeAttrs}>${linesHtml}</code></pre>`;
}

function renderTokensHtmlDetailed(result, options = {}, highlighter = null) {
  if (!result || !Array.isArray(result.tokens)) {
    throw new TypeError('renderTokensHtml expects a codeToTokens result');
  }
  const opts = options || {};
  const transformers = transformersFor(highlighter, opts);
  if (transformers.length === 0) {
    return { html: renderTokensHtmlLegacy(result, opts), context: null, transformers };
  }
  const built = buildTokensHast(result, opts, highlighter, {});
  return { html: serializeHastNode(built.root), context: built.context, transformers: built.transformers };
}

function renderResultHtml(highlighter, result, options = {}) {
  const opts = options || {};
  const rendered = renderTokensHtmlDetailed(result, opts, highlighter);
  let html = rendered.html;
  if (rendered.context) {
    for (const transformer of rendered.transformers) {
      if (typeof transformer.postprocess !== 'function') continue;
      const transformed = transformer.postprocess.call(rendered.context, html, opts);
      if (typeof transformed === 'string') html = transformed;
    }
  }
  return html;
}

function renderTokensHtml(result, options = {}) {
  return renderTokensHtmlDetailed(result, options, null).html;
}

function createHighlighterFromOptions(options) {
  if (options && options.highlighter instanceof SemalumeHighlighter) return options.highlighter;
  return new SemalumeHighlighter(options || {});
}

async function createHighlighter(options = {}) {
  const highlighter = createHighlighterFromOptions(options);
  if (options.loader && typeof options.loader.loadVocabulary === 'function' && !highlighter._vocabularyText) {
    try {
      const vocabulary = await options.loader.loadVocabulary();
      if (vocabulary && typeof vocabulary.text === 'string') highlighter._setVocabulary(vocabulary.text);
    } catch (_error) {
      // Vocabulary is optional; codeToHtml falls back to class-only output when absent.
    }
  }
  if (highlighter._preload.languages.length > 0) {
    await highlighter.loadLanguage(highlighter._preload.languages);
  }
  if (highlighter._preload.themes.length > 0) {
    await highlighter.loadTheme(highlighter._preload.themes);
  }
  if (highlighter._defaultThemeOption !== undefined) {
    const record = await highlighter._resolveThemeOptionAsync(highlighter._defaultThemeOption);
    highlighter._defaultThemeRecord = record;
    highlighter._defaultThemeOption = undefined;
    highlighter._defaultThemeConfigured = true;
  }
  return highlighter;
}

async function codeToHtml(code, options = {}) {
  const highlighter = await createHighlighter(options);
  const highlightOptions = { ...options };
  delete highlightOptions.highlighter;
  return highlighter.codeToHtml(code, highlightOptions);
}

async function codeToTokens(code, options = {}) {
  const highlighter = await createHighlighter(options);
  const highlightOptions = { ...options };
  delete highlightOptions.highlighter;
  return highlighter.codeToTokens(code, highlightOptions);
}

async function codeToTokensBase(code, options = {}) {
  const result = await codeToTokens(code, options);
  return result.tokens;
}

function codeToHtmlSync(code, options = {}) {
  const highlighter = createHighlighterFromOptions(options);
  return highlighter.codeToHtmlSync(code, options);
}

function codeToTokensSync(code, options = {}) {
  const highlighter = createHighlighterFromOptions(options);
  return highlighter.codeToTokensSync(code, options);
}

module.exports = {
  SemalumeHighlighter,
  createHighlighter,
  getHighlighter: createHighlighter,
  createHighlighterCore: createHighlighter,
  codeToHtml,
  codeToHtmlSync,
  codeToTokens,
  codeToTokensSync,
  codeToTokensBase,
  renderTokensHtml,
  flattenTokenLines,
  flattenTokens: flattenTokenLines,
  themeClassNameFromId,
  escapeHtmlText,
  escapeHtmlAttr,
  styleStringFromHtmlStyle,
  BUILTIN_LANGUAGE_ALIASES,
  SemalumeError,
};
