'use strict';

// Markdown and docs pipeline adapters: Markdown-it plugin, remark plugin,
// rehype plugin, and Astro integration. All of them share the highlighter core
// with the Shiki-style API and the streaming fence tokenizer, so output is
// identical wherever a fence is highlighted.

const {
  SemalumeHighlighter,
  createHighlighter,
  styleStringFromHtmlStyle,
} = require('./highlighter.js');

function resolveHighlighter(options) {
  if (options && options.highlighter instanceof SemalumeHighlighter) return options.highlighter;
  return new SemalumeHighlighter(options || {});
}

const HIGHLIGHT_OPTION_KEYS = ['theme', 'vocabulary', 'profile', 'entry'];

function pickHighlightOptions(options) {
  const picked = {};
  for (const key of HIGHLIGHT_OPTION_KEYS) {
    if (options[key] !== undefined) picked[key] = options[key];
  }
  return picked;
}

function hastClassList(value) {
  if (Array.isArray(value)) return value.map(String).filter(Boolean);
  if (typeof value === 'string') return value.split(/\s+/).filter(Boolean);
  return [];
}

function mergeClassLists(left, right) {
  const merged = [];
  for (const item of [...(left || []), ...(right || [])]) {
    if (typeof item === 'string' && item.length > 0 && !merged.includes(item)) merged.push(item);
  }
  return merged;
}

function tokenToHast(token) {
  const style = styleStringFromHtmlStyle(token.htmlStyle);
  const classes = Array.isArray(token.classes) ? token.classes : [];
  if (!style && classes.length === 0) {
    return { type: 'text', value: token.content };
  }
  const properties = {};
  if (classes.length > 0) properties.className = classes.slice();
  if (style) properties.style = style;
  return {
    type: 'element',
    tagName: 'span',
    properties,
    children: [{ type: 'text', value: token.content }],
  };
}

function resultToHast(result, options = {}) {
  if (!result || !Array.isArray(result.tokens)) {
    throw new TypeError('resultToHast expects a codeToTokens result');
  }
  const opts = options || {};
  const preClasses = ['shiki'];
  if (result.themeClassName) preClasses.push(result.themeClassName);
  const preProperties = { className: preClasses };
  let rootStyle = result.rootStyle || '';
  if (opts.rootStyle === false) rootStyle = '';
  else if (typeof opts.rootStyle === 'string') rootStyle = opts.rootStyle;
  if (rootStyle) preProperties.style = rootStyle;
  if (opts.tabindex !== false && opts.tabindex !== null) {
    preProperties.tabIndex = opts.tabindex === undefined ? 0 : opts.tabindex;
  }
  const codeProperties = {};
  if (opts.codeClass) codeProperties.className = [opts.codeClass];
  const codeChildren = [];
  result.tokens.forEach((line, lineIndex) => {
    if (lineIndex > 0) codeChildren.push({ type: 'text', value: '\n' });
    codeChildren.push({
      type: 'element',
      tagName: 'span',
      properties: { className: ['line'] },
      children: line.filter((token) => token.content.length > 0).map(tokenToHast),
    });
  });
  const codeNode = {
    type: 'element',
    tagName: 'code',
    properties: codeProperties,
    children: codeChildren,
  };
  return {
    type: 'element',
    tagName: 'pre',
    properties: preProperties,
    children: [codeNode],
  };
}

function visitMdast(node, visitor) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node.children)) {
    for (const child of node.children) visitMdast(child, visitor);
  }
  visitor(node);
}

function hastTextContent(node) {
  if (!node) return '';
  if (node.type === 'text') return node.value || '';
  if (Array.isArray(node.children)) {
    return node.children.map((child) => hastTextContent(child)).join('');
  }
  return '';
}

function visitHast(node, visitor) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node.children)) {
    for (let index = 0; index < node.children.length; index += 1) {
      const child = node.children[index];
      visitor(child, node, index);
      visitHast(node.children[index], visitor);
    }
  }
}

// Markdown-it plugin: install with `md.use(markdownItPlugin, options)`.
// Languages/themes must be loaded in the highlighter already (use
// `createHighlighter()` with a loader to preload them before rendering).
function markdownItPlugin(md, options = {}) {
  if (!md || typeof md !== 'object' || !md.options || typeof md.options !== 'object') {
    throw new TypeError('markdownItPlugin expects a markdown-it instance');
  }
  const highlighter = resolveHighlighter(options);
  const previousHighlight = typeof md.options.highlight === 'function' ? md.options.highlight : null;
  const highlight = (code, langInfo, attrs) => {
    const requested = langInfo || options.defaultLanguage;
    if (!requested) {
      return previousHighlight ? previousHighlight(code, langInfo, attrs) : undefined;
    }
    const resolved = highlighter.resolveLanguage(requested);
    if (!resolved || resolved.plaintext) {
      return previousHighlight ? previousHighlight(code, langInfo, attrs) : undefined;
    }
    const highlightOptions = Object.assign({}, pickHighlightOptions(options), {
      lang: requested,
      codeClass: `language-${requested}`,
    });
    try {
      return highlighter.codeToHtmlSync(code, highlightOptions);
    } catch (error) {
      if (typeof options.onError === 'function') {
        const fallback = options.onError(error, { code, lang: requested, attrs });
        if (fallback !== undefined) return fallback;
      }
      throw error;
    }
  };
  md.options.highlight = highlight;
  md.semalume = { highlighter, highlight };
  return md;
}

// remark plugin: transforms mdast `code` nodes into hast `pre > code` shiki
// trees via `data.hName` / `data.hProperties` / `data.hChildren`, so it works
// with remark-rehype and Astro's Markdown pipeline without extra dependencies.
function remarkSemalume(options = {}) {
  const highlighter = resolveHighlighter(options);
  const transformer = function transformer(tree) {
    visitMdast(tree, (node) => {
      if (!node || node.type !== 'code') return;
      const requested = node.lang || options.defaultLanguage;
      if (!requested) return;
      const resolved = highlighter.resolveLanguage(requested);
      if (!resolved || resolved.plaintext) {
        if (options.onUnknown === 'throw') {
          throw new Error(`semalume: language ${JSON.stringify(requested)} is not loaded`);
        }
        return;
      }
      try {
        const result = highlighter.codeToTokensSync(
          node.value,
          Object.assign({}, pickHighlightOptions(options), { lang: requested })
        );
        const pre = resultToHast(result, {
          codeClass: `language-${requested}`,
          rootStyle: options.rootStyle,
          tabindex: options.tabindex,
          includeClasses: options.includeClasses,
        });
        // remark-rehype applies `data.hName`/`hProperties`/`hChildren` to the
        // inner <code> element of its default code handler, which would wrap
        // our <pre> in another <pre>. Turning the node into an unknown mdast
        // node makes remark-rehype's default unknown handler emit our pre tree
        // directly (its `data.hName` replaces the placeholder div).
        node.type = 'semalumeCode';
        node.children = [];
        node.data = Object.assign({}, node.data || {}, {
          hName: pre.tagName,
          hProperties: pre.properties,
          hChildren: pre.children,
        });
      } catch (error) {
        if (typeof options.onError === 'function') {
          const outcome = options.onError(error, node);
          if (outcome === false) return;
        }
        throw error;
      }
    });
    return tree;
  };
  transformer.semalume = { highlighter };
  return transformer;
}

// rehype plugin: finds `<pre><code class="language-*">` elements in a hast
// tree and replaces them with the same shiki-shaped tree the other adapters
// produce.
function rehypeSemalume(options = {}) {
  const highlighter = resolveHighlighter(options);
  const transformer = function transformer(tree) {
    visitHast(tree, (node, parent, index) => {
      if (!node || node.type !== 'element' || node.tagName !== 'pre') return;
      if (!Array.isArray(node.children)) return;
      let codeNode = null;
      for (const child of node.children) {
        if (child && child.type === 'element' && child.tagName === 'code') {
          if (codeNode) return; // more than one code child: leave as-is
          codeNode = child;
        } else if (child && child.type === 'text' && !/^\s*$/.test(child.value || '')) {
          return; // mixed content: leave as-is
        }
      }
      if (!codeNode) return;
      const preClasses = hastClassList(node.properties && node.properties.className);
      if (options.skipHighlighted !== false && preClasses.includes('shiki')) return;
      const codeClasses = hastClassList(codeNode.properties && codeNode.properties.className);
      let requested = options.defaultLanguage;
      for (const className of codeClasses) {
        const match = /^(?:language|lang)-(.+)$/.exec(className);
        if (match) {
          requested = match[1];
          break;
        }
      }
      if (codeNode.properties && typeof codeNode.properties['data-language'] === 'string') {
        requested = codeNode.properties['data-language'];
      }
      if (!requested) return;
      const resolved = highlighter.resolveLanguage(requested);
      if (!resolved || resolved.plaintext) return;
      const code = hastTextContent(codeNode);
      try {
        const result = highlighter.codeToTokensSync(
          code,
          Object.assign({}, pickHighlightOptions(options), { lang: requested })
        );
        const built = resultToHast(result, {
          codeClass: `language-${requested}`,
          rootStyle: options.rootStyle,
          tabindex: options.tabindex,
          includeClasses: options.includeClasses,
        });
        const builtCode = built.children[0];
        const mergedPreProperties = Object.assign({}, node.properties || {}, built.properties);
        mergedPreProperties.className = mergeClassLists(preClasses, built.properties.className);
        const mergedCodeProperties = Object.assign({}, codeNode.properties || {}, builtCode.properties);
        mergedCodeProperties.className = mergeClassLists(codeClasses, builtCode.properties.className);
        parent.children[index] = {
          type: 'element',
          tagName: 'pre',
          properties: mergedPreProperties,
          children: [
            {
              type: 'element',
              tagName: 'code',
              properties: mergedCodeProperties,
              children: builtCode.children,
            },
          ],
        };
      } catch (error) {
        if (typeof options.onError === 'function') {
          const outcome = options.onError(error, node);
          if (outcome === false) return;
        }
        throw error;
      }
    });
    return tree;
  };
  transformer.semalume = { highlighter };
  return transformer;
}

// Astro integration: registers the remark (default) and/or rehype plugin via
// `astro:config:setup`. Async loaders are preloaded in the hook so the
// synchronous plugins see ready languages, themes, and vocabulary.
function astroSemalume(options = {}) {
  const mode = options.mode || 'remark';
  if (mode !== 'remark' && mode !== 'rehype' && mode !== 'both') {
    throw new TypeError('astroSemalume mode must be "remark", "rehype", or "both"');
  }
  return {
    name: 'semalume',
    hooks: {
      'astro:config:setup': async ({ updateConfig } = {}) => {
        if (typeof updateConfig !== 'function') {
          throw new TypeError('astroSemalume astro:config:setup requires updateConfig');
        }
        const engineOptions = Object.assign({}, options);
        delete engineOptions.mode;
        let highlighter = engineOptions.highlighter;
        if (!(highlighter instanceof SemalumeHighlighter)) {
          highlighter = await createHighlighter(engineOptions);
        }
        const pluginOptions = Object.assign({}, engineOptions, { highlighter });
        const markdown = {};
        if (mode === 'remark' || mode === 'both') {
          markdown.remarkPlugins = [[remarkSemalume, pluginOptions]];
        }
        if (mode === 'rehype' || mode === 'both') {
          markdown.rehypePlugins = [[rehypeSemalume, pluginOptions]];
        }
        const config = { markdown };
        updateConfig(config);
        return config;
      },
    },
  };
}

module.exports = {
  markdownItPlugin,
  markdownItSemalume: markdownItPlugin,
  remarkSemalume,
  rehypeSemalume,
  astroSemalume,
  resultToHast,
  tokensToHast: resultToHast,
};
