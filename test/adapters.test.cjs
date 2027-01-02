'use strict';

// Drop-in browser/docs adapter tests: Shiki-compatible codeToHtml/codeToTokens,
// Markdown-it plugin, remark/rehype plugins, Astro integration, Prism adapter,
// loader-backed highlighting, and the theme bridge interop hook.

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const {
  Runtime,
  SemalumeError,
  NotFoundError,
  SemalumeHighlighter,
  createHighlighter,
  codeToHtml,
  codeToTokens,
  codeToTokensBase,
  codeToHtmlSync,
  codeToTokensSync,
  flattenTokenLines,
  markdownItPlugin,
  remarkSemalume,
  rehypeSemalume,
  astroSemalume,
  prismPlugin,
  prismHighlight,
  prismTokenForRole,
  BundleLoader,
  ValidationError,
} = require('../index.js');
const fixture = require('./fixture.cjs');

const root = path.resolve(__dirname, '../..');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');
const THEME = read('build/artifacts/themes/base16.dark.smlt.json');
const LIGHT_THEME = read('build/artifacts/themes/base16.light.smlt.json');
const VOCABULARY = read('grammars/vocabulary/semalume-vocabulary.json');

function loadBase() {
  return fixture.loadBaseTexts();
}

function makeRuntime() {
  const base = loadBase();
  return new Runtime(base.grammarText, base.semanticsText);
}

function makeHighlighter(extra = {}) {
  return new SemalumeHighlighter({
    runtime: makeRuntime(),
    theme: THEME,
    vocabulary: VOCABULARY,
    ...extra,
  });
}

function shikiTokens(highlighter, code, options = {}) {
  return highlighter.codeToTokensSync(code, { lang: 'json', ...options });
}

async function testShikiTokensAndHtml() {
  const highlighter = makeHighlighter();
  assert.deepEqual(highlighter.getLoadedLanguages(), ['json']);
  assert.ok(highlighter.getLoadedThemes().includes('base16.dark'));

  const input = '{"a": [1, true],\n "b": "é😀"}\n';
  const result = shikiTokens(highlighter, input);
  assert.equal(result.lang, 'json');
  assert.equal(result.themeName, 'base16.dark');
  assert.equal(result.fg, '#d8d8d8');
  assert.equal(result.bg, '#181818');
  assert.equal(result.rootStyle, 'background-color:#181818;color:#d8d8d8');
  assert.equal(result.plaintext, false);
  assert.equal(result.tokens.length, 3, 'trailing newline yields a final empty line');
  assert.deepEqual(result.tokens[2], []);
  assert.deepEqual(result.flatTokens, flattenTokenLines(result.tokens));

  // Line contents reconstruct the input exactly, including newlines.
  assert.equal(
    result.tokens.map((line) => line.map((token) => token.content).join('')).join('\n'),
    input
  );

  // Offsets are global UTF-16 code-unit offsets into the input.
  for (const token of result.flatTokens) {
    assert.equal(
      input.slice(token.offset, token.offset + token.content.length),
      token.content,
      `offset match for ${JSON.stringify(token.content)}`
    );
  }
  const trueToken = result.flatTokens.find((token) => token.content === 'true');
  assert.equal(trueToken.role, 'keyword.constant');
  assert.equal(trueToken.color, '#dc9656');
  assert.equal(trueToken.htmlStyle.color, '#dc9656');
  assert.equal(trueToken.fontStyle, 0);
  assert.deepEqual(trueToken.modifiers, []);
  assert.ok(trueToken.classes.includes('sl-keyword-constant'));
  const numberToken = result.flatTokens.find((token) => token.content === '1');
  assert.equal(numberToken.role, 'number.integer');
  assert.equal(numberToken.color, '#a1b56c');
  // Surrogate pair (😀) advances the UTF-16 offset by 2 code units.
  const emojiToken = result.flatTokens.find((token) => token.content.includes('😀'));
  assert.equal(
    input.indexOf('é😀'),
    emojiToken.offset + emojiToken.content.indexOf('é')
  );

  const html = highlighter.codeToHtmlSync(input, { lang: 'json' });
  assert.ok(html.startsWith(
    '<pre class="shiki sl-theme-base16-dark" style="background-color:#181818;color:#d8d8d8" tabindex="0"><code>'
  ));
  assert.ok(html.includes('<span class="line">'));
  assert.ok(html.includes('<span class="sl-keyword-constant" style="color:#dc9656">true</span>'));
  assert.ok(html.endsWith('</code></pre>'));
  assert.equal(html.split('\n').length, 3, 'line spans are newline separated');

  // HTML escaping matches Shiki/hast text escaping for `&` and `<`.
  const escaped = highlighter.codeToHtmlSync('{"x": "<&>"}', { lang: 'json' });
  assert.ok(escaped.includes('&#x3C;&#x26;>'));
  assert.ok(!escaped.includes('<&>'));

  // CRLF: the CR is not rendered but offsets still address the original code.
  const crlf = '{\r\n"a": 1\r\n}';
  const crlfResult = shikiTokens(highlighter, crlf);
  assert.equal(crlfResult.tokens.length, 3);
  assert.ok(!crlfResult.flatTokens.some((token) => token.content.includes('\r')));
  for (const token of crlfResult.flatTokens) {
    assert.equal(crlf.slice(token.offset, token.offset + token.content.length), token.content);
  }
  const crlfHtml = highlighter.codeToHtmlSync(crlf, { lang: 'json' });
  assert.ok(!crlfHtml.includes('\r'));
  assert.deepEqual(
    crlfResult.tokens.map((line) => line.map((token) => token.content).join('')),
    ['{', '"a": 1', '}']
  );

  // Shiki-style options.
  const custom = highlighter.codeToHtmlSync('{"a": 1}', {
    lang: 'json',
    rootStyle: false,
    tabindex: false,
    codeClass: 'language-json',
  });
  assert.ok(custom.startsWith('<pre class="shiki sl-theme-base16-dark"><code class="language-json">'));
  assert.ok(!custom.includes('tabindex'));
  const customStyle = highlighter.codeToHtmlSync('{"a": 1}', { lang: 'json', rootStyle: 'color:red' });
  assert.ok(customStyle.includes('style="color:red"'));

  // Async surface matches the sync surface and the top-level convenience API.
  const asyncTokens = await highlighter.codeToTokens(input, { lang: 'json' });
  assert.deepEqual(asyncTokens, result);
  assert.equal(await highlighter.codeToHtml(input, { lang: 'json' }), html);
  assert.deepEqual(await highlighter.codeToTokensBase(input, { lang: 'json' }), result.tokens);
  const topHtml = await codeToHtml(input, {
    runtime: makeRuntime(),
    theme: THEME,
    vocabulary: VOCABULARY,
    lang: 'json',
  });
  assert.equal(topHtml, html);
  const topTokens = await codeToTokens(input, {
    runtime: makeRuntime(),
    theme: THEME,
    vocabulary: VOCABULARY,
    lang: 'json',
  });
  assert.deepEqual(topTokens, result);
  assert.equal(
    codeToHtmlSync(input, { runtime: makeRuntime(), theme: THEME, vocabulary: VOCABULARY, lang: 'json' }),
    html
  );
  assert.deepEqual(
    codeToTokensSync(input, { runtime: makeRuntime(), theme: THEME, vocabulary: VOCABULARY, lang: 'json' }),
    result
  );
  assert.deepEqual(
    await codeToTokensBase(input, { runtime: makeRuntime(), theme: THEME, vocabulary: VOCABULARY, lang: 'json' }),
    result.tokens
  );
}

function testPlaintextAndFallbacks() {
  const highlighter = makeHighlighter();

  // Plaintext languages produce one token per line with no styling spans.
  const plain = shikiTokens(highlighter, 'a < b\nc & d', { lang: 'text' });
  assert.equal(plain.plaintext, true);
  assert.equal(plain.lang, 'text');
  assert.deepEqual(plain.tokens.map((line) => line.map((token) => token.content)), [
    ['a < b'],
    ['c & d'],
  ]);
  assert.ok(plain.tokens.flat().every((token) => token.role === 'text' && token.color === undefined));
  const plainHtml = highlighter.codeToHtmlSync('a < b', { lang: 'plaintext' });
  assert.ok(plainHtml.includes('a &#x3C; b'));
  assert.ok(!plainHtml.includes('<span style'));
  assert.ok(plainHtml.includes('<pre class="shiki sl-theme-base16-dark"'));

  // Unknown language is a typed NotFoundError naming what is loaded.
  assert.throws(
    () => highlighter.codeToTokensSync('x = 1', { lang: 'python' }),
    (error) => error instanceof NotFoundError && /python/.test(error.message) && /json/.test(error.message)
  );
  assert.throws(() => codeToHtmlSync('x', { runtime: makeRuntime(), theme: THEME, lang: 'python' }), /not loaded/);

  // Theme 'none' produces unstyled, class-less tokens but keeps line structure.
  const none = highlighter.codeToTokensSync('{"a": 1}', { lang: 'json', theme: 'none' });
  assert.equal(none.rootStyle, '');
  assert.equal(none.themeName, undefined);
  assert.ok(none.flatTokens.every((token) => token.classes.length === 0 && token.color === undefined));
  const noneHtml = highlighter.codeToHtmlSync('{"a": 1}', { lang: 'json', theme: 'none' });
  assert.ok(noneHtml.startsWith('<pre class="shiki" tabindex="0"><code>'));
  assert.ok(noneHtml.includes('<span class="line">{"a": 1}</span>'));

  // Without a vocabulary the adapter falls back to class-based spans.
  const classOnly = new SemalumeHighlighter({ runtime: makeRuntime(), theme: THEME });
  const classOnlyHtml = classOnly.codeToHtmlSync('{"a": true}', { lang: 'json' });
  assert.ok(classOnlyHtml.includes('<span class="sl-keyword-constant">true</span>'));
  assert.ok(!classOnlyHtml.includes('style="color:#dc9656"'));
  const classOnlyTokens = classOnly.codeToTokensSync('{"a": true}', { lang: 'json' });
  assert.ok(classOnlyTokens.flatTokens.some((token) => token.role === 'keyword.constant' && token.color === undefined));
  assert.throws(() => classOnly.themeCss(), /vocabulary/);
}

function testAliasesAndLoader() {
  const highlighter = makeHighlighter({ aliases: { j: 'json', JS: 'json' } });
  assert.equal(highlighter.codeToTokensSync('{"a":1}', { lang: 'j' }).lang, 'json');
  assert.equal(highlighter.codeToTokensSync('{"a":1}', { lang: 'js' }).lang, 'json');
  assert.equal(highlighter.codeToTokensSync('{"a":1}', { lang: 'JSON' }).lang, 'json');

  // Built-in ecosystem alias resolves when the target language is loaded.
  const jsGrammar = read('build/artifacts/languages/javascript/javascript.parg.json');
  const jsSemantics = read('build/artifacts/languages/javascript/javascript.smls.json');
  const jsRuntime = new Runtime(jsGrammar, jsSemantics);
  assert.equal(jsRuntime.language, 'javascript');
  const withJs = new SemalumeHighlighter({
    runtimes: { javascript: jsRuntime },
    theme: THEME,
    vocabulary: VOCABULARY,
  });
  const jsResult = withJs.codeToTokensSync('const x = 1;', { lang: 'js' });
  assert.equal(jsResult.lang, 'javascript');
  assert.ok(jsResult.flatTokens.some((token) => token.role === 'keyword.declaration'));
  assert.throws(() => withJs.codeToTokensSync('x', { lang: 'py' }), NotFoundError);

  // Language specs construct runtimes from compiled artifact JSON.
  const base = loadBase();
  const specHighlighter = new SemalumeHighlighter({
    languages: {
      json: { grammarJson: base.grammarText, classificationJson: base.semanticsText, aliases: ['jdata'] },
    },
    theme: THEME,
    vocabulary: VOCABULARY,
  });
  assert.equal(specHighlighter.codeToTokensSync('{}', { lang: 'jdata' }).lang, 'json');

  return (async () => {
    const built = await fixture.buildBundle({
      languages: ['json', 'outer'],
      themes: ['base16.dark'],
    });
    const loader = await BundleLoader.fromPreloaded(built);
    const loaded = await createHighlighter({ loader, langs: ['json'], themes: ['base16.dark'] });
    assert.deepEqual(loaded.getLoadedLanguages(), ['json']);
    assert.ok(loaded.getLoadedThemes().includes('base16.dark'));
    const loaderHtml = await loaded.codeToHtml('{"a": 1}', { lang: 'json' });
    assert.ok(loaderHtml.includes('sl-keyword-constant') || loaderHtml.includes('sl-number-integer'));
    assert.ok(loaderHtml.includes('style="color:#a1b56c"'), 'loader supplies vocabulary for inline styles');

    // Aliases from the language package metadata register with the handle.
    const outerId = await loaded.loadLanguage('outeralias');
    assert.equal(outerId, 'outer');
    assert.ok(loaded.hasLanguage('ot'));
    assert.ok(loaded.hasLanguage('outeralias'));

    // Top-level async API can load language and theme through the loader.
    const viaTop = await codeToHtml('{"a": 1}', {
      loader,
      lang: 'json',
      theme: 'base16.dark',
    });
    assert.equal(viaTop, loaderHtml);

    // Sync API explains that loader-backed themes need async loading first.
    const fresh = new SemalumeHighlighter({ loader, runtime: makeRuntime() });
    assert.throws(
      () => fresh.codeToTokensSync('{}', { lang: 'json', theme: 'base16.dark' }),
      /not loaded/
    );
    await fresh.loadTheme('base16.dark');
    assert.ok(fresh.codeToHtmlSync('{"a": 1}', { lang: 'json' }).includes('sl-theme-base16-dark'));
  })();
}

async function testThemeBridge() {
  const themeBridgeCalls = [];
  const bridgeHighlighter = makeHighlighter({
    themeBridge(input, context) {
      themeBridgeCalls.push({ input, name: context.name });
      return THEME;
    },
  });
  const shikiLikeTheme = {
    name: 'nord',
    type: 'dark',
    colors: { 'editor.background': '#2e3440' },
    tokenColors: [{ scope: 'keyword', settings: { foreground: '#81a1c1' } }],
  };
  const bridgedHtml = bridgeHighlighter.codeToHtmlSync('{"a": 1}', {
    lang: 'json',
    theme: shikiLikeTheme,
  });
  assert.equal(bridgeHighlighter.codeToHtmlSync('{"a": 1}', { lang: 'json' }), bridgedHtml);
  assert.ok(bridgedHtml.includes('sl-theme-base16-dark'));
  assert.equal(themeBridgeCalls.length, 1, 'bridge result cached per theme object');
  assert.equal(themeBridgeCalls[0].input, shikiLikeTheme);

  // Object-shaped async bridge, used through the async API and loadTheme.
  const asyncBridge = {
    async importTheme(input) {
      if (!input || input.type !== 'light') throw new Error('unexpected theme');
      return THEME;
    },
  };
  const asyncHighlighter = new SemalumeHighlighter({
    runtime: makeRuntime(),
    vocabulary: VOCABULARY,
    themeBridge: asyncBridge,
  });
  const asyncTheme = { name: 'custom-light', type: 'light', colors: {}, tokenColors: [] };
  const asyncHtml = await asyncHighlighter.codeToHtml('{"a": 1}', { lang: 'json', theme: asyncTheme });
  assert.equal(asyncHtml, bridgedHtml);
  assert.throws(
    () => asyncHighlighter.codeToHtmlSync('{"a": 1}', { lang: 'json', theme: { type: 'light' } }),
    /Promise/
  );

  // Missing bridge produces migration guidance, not a TypeError.
  const noBridge = makeHighlighter();
  assert.throws(
    () => noBridge.codeToHtmlSync('{}', { lang: 'json', theme: shikiLikeTheme }),
    (error) =>
      error instanceof ValidationError &&
      /themes bridge/.test(error.message) &&
      /themeBridge/.test(error.message)
  );
  // Invalid bridge output is rejected.
  const badBridge = makeHighlighter({ themeBridge: () => ({ kind: 'not-a-theme' }) });
  assert.throws(
    () => badBridge.codeToHtmlSync('{}', { lang: 'json', theme: shikiLikeTheme }),
    /semalume\.theme/
  );

  // Theme CSS projection (themes bridge CSS export path).
  const css = bridgeHighlighter.themeCss();
  assert.ok(css.includes('.sl-keyword-constant{color:#dc9656'));
  assert.ok(css.includes('.sl-root{color:#d8d8d8;background-color:#181818}'));
  assert.equal(bridgeHighlighter.themeCss('base16.dark'), css);
}

function testMarkdownIt() {
  const MarkdownIt = require('markdown-it');
  const md = new MarkdownIt();
  const before = md.render('```json\n{"a": 1}\n```\n');
  assert.ok(before.startsWith('<pre><code class="language-json">'));
  md.use(markdownItPlugin, {
    runtime: makeRuntime(),
    theme: THEME,
    vocabulary: VOCABULARY,
    aliases: { j: 'json' },
  });
  assert.ok(md.semalume && md.semalume.highlighter instanceof SemalumeHighlighter);

  const source = [
    '# Heading',
    '',
    '```j title="example" {1}',
    '{"a": [1, true]}',
    '```',
    '',
    '```unknownlang',
    'plain text',
    '```',
    '',
    '```',
    'no language',
    '```',
    '',
  ].join('\n');
  const html = md.render(source);
  assert.ok(html.includes('<h1>Heading</h1>'));
  assert.ok(html.includes('<pre class="shiki sl-theme-base16-dark"'));
  assert.ok(html.includes('<code class="language-j">'));
  assert.ok(html.includes('<span class="sl-keyword-constant" style="color:#dc9656">true</span>'));
  assert.ok(html.includes('<pre><code class="language-unknownlang">plain text\n</code></pre>'));
  assert.ok(html.includes('<pre><code>no language\n</code></pre>'));
  assert.ok(!html.includes('title=&quot;example&quot;'), 'meta after the info language is ignored');

  // defaultLanguage applies to fences without an info string.
  const mdDefault = new MarkdownIt();
  mdDefault.use(markdownItPlugin, {
    runtime: makeRuntime(),
    theme: THEME,
    vocabulary: VOCABULARY,
    defaultLanguage: 'json',
  });
  const defaultHtml = mdDefault.render('```\n{"a": 1}\n```\n');
  assert.ok(defaultHtml.includes('<pre class="shiki'));
  assert.ok(defaultHtml.includes('<span class="sl-entity-name-label"'));

  // A pre-existing highlight function remains the fallback for unknown langs.
  const mdFallback = new MarkdownIt({
    highlight(str, lang) {
      if (lang === 'special') return `<pre class="special">${str}</pre>`;
      return '';
    },
  });
  mdFallback.use(markdownItPlugin, {
    runtime: makeRuntime(),
    theme: THEME,
    vocabulary: VOCABULARY,
  });
  const fallbackHtml = mdFallback.render('```special\nabc\n```\n');
  assert.ok(fallbackHtml.includes('<pre class="special">abc\n</pre>'));
}

async function testRemarkRehypeAstro() {
  const { unified } = require('unified');
  const remarkParse = require('remark-parse').default;
  const remarkRehype = require('remark-rehype').default;
  const rehypeStringify = require('rehype-stringify').default;
  const options = {
    runtime: makeRuntime(),
    theme: THEME,
    vocabulary: VOCABULARY,
    aliases: { j: 'json' },
  };

  // Markdown pipeline: remark -> remark-rehype -> HTML.
  const markdown = [
    '# Title',
    '',
    '```j',
    '{"a": 1}',
    '```',
    '',
    '```unknown',
    'x',
    '```',
    '',
  ].join('\n');
  const remarkOut = String(
    await unified()
      .use(remarkParse)
      .use(remarkSemalume, options)
      .use(remarkRehype)
      .use(rehypeStringify)
      .process(markdown)
  );
  assert.ok(remarkOut.includes('<h1>Title</h1>'));
  assert.ok(remarkOut.startsWith('<h1>Title</h1>\n<pre class="shiki sl-theme-base16-dark"') ||
    remarkOut.includes('<pre class="shiki sl-theme-base16-dark"'));
  assert.ok(!remarkOut.includes('<pre><pre'), 'no double wrapping');
  assert.ok(remarkOut.includes('<code class="language-j">'));
  assert.ok(remarkOut.includes('<span class="sl-number-integer" style="color:#a1b56c">1</span>'));
  assert.ok(remarkOut.includes('<pre><code class="language-unknown">x\n</code></pre>'));

  // Rehype pipeline: highlight `<pre><code class="language-*">` elements.
  const rehypeOut = String(
    await unified()
      .use(remarkParse)
      .use(remarkRehype)
      .use(rehypeSemalume, options)
      .use(rehypeStringify)
      .process(markdown)
  );
  assert.ok(rehypeOut.includes('<pre class="shiki sl-theme-base16-dark"'));
  assert.ok(rehypeOut.includes('<span class="sl-number-integer" style="color:#a1b56c">1</span>'));
  assert.ok(rehypeOut.includes('<pre><code class="language-unknown">x\n</code></pre>'));

  // Rehype skips already highlighted blocks (idempotent when chained).
  const twice = String(
    await unified()
      .use(remarkParse)
      .use(remarkRehype)
      .use(rehypeSemalume, options)
      .use(rehypeSemalume, options)
      .use(rehypeStringify)
      .process(markdown)
  );
  assert.equal(twice, rehypeOut);

  // Astro integration (remark default) registers the remark plugin.
  const integration = astroSemalume(options);
  assert.equal(integration.name, 'semalume');
  assert.equal(typeof integration.hooks['astro:config:setup'], 'function');
  let captured;
  await integration.hooks['astro:config:setup']({
    updateConfig(config) {
      captured = config;
    },
  });
  assert.ok(Array.isArray(captured.markdown.remarkPlugins));
  assert.equal(captured.markdown.remarkPlugins.length, 1);
  assert.equal(captured.markdown.remarkPlugins[0][0], remarkSemalume);
  assert.ok(captured.markdown.remarkPlugins[0][1].highlighter instanceof SemalumeHighlighter);
  const astroOut = String(
    await unified()
      .use(remarkParse)
      .use(captured.markdown.remarkPlugins[0][0], captured.markdown.remarkPlugins[0][1])
      .use(remarkRehype)
      .use(rehypeStringify)
      .process('```json\n{"a": 1}\n```\n')
  );
  assert.ok(astroOut.includes('<pre class="shiki sl-theme-base16-dark"'));
  assert.ok(astroOut.includes('sl-number-integer'));

  // Astro rehype/both modes and async loader preloading.
  const built = await fixture.buildBundle({ languages: ['json'], themes: ['base16.dark'] });
  const loader = await BundleLoader.fromPreloaded(built);
  const asyncIntegration = astroSemalume({
    loader,
    langs: ['json'],
    themes: ['base16.dark'],
    mode: 'both',
  });
  let asyncCaptured;
  await asyncIntegration.hooks['astro:config:setup']({
    updateConfig(config) {
      asyncCaptured = config;
    },
  });
  assert.equal(asyncCaptured.markdown.remarkPlugins[0][0], remarkSemalume);
  assert.equal(asyncCaptured.markdown.rehypePlugins[0][0], rehypeSemalume);
  assert.deepEqual(asyncCaptured.markdown.remarkPlugins[0][1].highlighter.getLoadedLanguages(), ['json']);
  const loaderOut = String(
    await unified()
      .use(remarkParse)
      .use(asyncCaptured.markdown.remarkPlugins[0][0], asyncCaptured.markdown.remarkPlugins[0][1])
      .use(remarkRehype)
      .use(rehypeStringify)
      .process('```json\n{"a": 1}\n```\n')
  );
  assert.ok(loaderOut.includes('sl-number-integer'));
  assert.ok(loaderOut.includes('style="color:#a1b56c"'));

  const rehypeOnly = astroSemalume({ ...options, mode: 'rehype' });
  let rehypeCaptured;
  await rehypeOnly.hooks['astro:config:setup']({
    updateConfig(config) {
      rehypeCaptured = config;
    },
  });
  assert.equal(rehypeCaptured.markdown.remarkPlugins, undefined);
  assert.equal(rehypeCaptured.markdown.rehypePlugins[0][0], rehypeSemalume);
  assert.throws(() => astroSemalume({ mode: 'wat' }), /mode/);
}

function testPrism() {
  const options = {
    runtime: makeRuntime(),
    theme: THEME,
    vocabulary: VOCABULARY,
    aliases: { j: 'json' },
  };
  assert.equal(prismTokenForRole('keyword.constant'), 'boolean');
  assert.equal(prismTokenForRole('keyword.declaration'), 'keyword');
  assert.equal(prismTokenForRole('number.integer'), 'number');
  assert.equal(prismTokenForRole('string.quoted.double'), 'string');
  assert.equal(prismTokenForRole('string.regexp'), 'regex');
  assert.equal(prismTokenForRole('comment.preprocessor'), 'prolog');
  assert.equal(prismTokenForRole('comment.line'), 'comment');
  assert.equal(prismTokenForRole('entity.name.function'), 'function');
  assert.equal(prismTokenForRole('entity.name.class'), 'class-name');
  assert.equal(prismTokenForRole('entity.name.namespace'), 'namespace');
  assert.equal(prismTokenForRole('entity.name.property'), 'property');
  assert.equal(prismTokenForRole('entity.name.tag'), 'tag');
  assert.equal(prismTokenForRole('entity.name.attribute'), 'attr-name');
  assert.equal(prismTokenForRole('punctuation'), 'punctuation');
  assert.equal(prismTokenForRole('operator'), 'operator');
  assert.equal(prismTokenForRole('whitespace'), null);
  assert.equal(prismTokenForRole('text'), null);

  const html = prismHighlight('{"a": [1, true]}', 'json', options);
  assert.equal(
    html,
    '<span class="token punctuation">{</span>' +
      '<span class="token variable">"a"</span>' +
      '<span class="token punctuation">:</span> ' +
      '<span class="token punctuation">[</span>' +
      '<span class="token number">1</span>' +
      '<span class="token punctuation">,</span> ' +
      '<span class="token boolean">true</span>' +
      '<span class="token punctuation">]</span>' +
      '<span class="token punctuation">}</span>'
  );
  const escaped = prismHighlight('{"x": "a<b&c"}', 'json', options);
  assert.ok(escaped.includes('a&lt;b&amp;c'));

  // Prism plugin installs over a real Prism instance and falls back for
  // languages Semalume is not configured for.
  const Prism = require('prismjs');
  const originalHighlight = Prism.highlight;
  const hadJson = Object.prototype.hasOwnProperty.call(Prism.languages, 'json');
  const plugin = prismPlugin(Prism, options);
  assert.equal(Prism.highlight, plugin.Prism.highlight);
  assert.ok(Prism.languages.json, 'placeholder grammar registered so highlightElement dispatches');
  assert.equal(
    Prism.highlight('{"a": 1}', Prism.languages.json, 'json'),
    prismHighlight('{"a": 1}', 'json', options)
  );
  assert.equal(
    Prism.highlight('{"a": 1}', Prism.languages.json, 'j'),
    prismHighlight('{"a": 1}', 'json', options)
  );
  assert.equal(
    Prism.highlight('const x = 1', Prism.languages.javascript, 'clike'),
    originalHighlight('const x = 1', Prism.languages.javascript, 'clike')
  );
  plugin.uninstall();
  assert.equal(Prism.highlight, originalHighlight);
  assert.equal(Object.prototype.hasOwnProperty.call(Prism.languages, 'json'), hadJson);
  plugin.uninstall(); // idempotent
}

function testTransformers() {
  const highlighter = makeHighlighter();
  const events = [];
  const html = highlighter.codeToHtmlSync('{"a": [1, true]}\n{"b": 2}', {
    lang: 'json',
    transformers: [
      {
        name: 'postprocess',
        enforce: 'post',
        postprocess(output) {
          events.push('postprocess');
          return `<!--wrapped-->${output}`;
        },
      },
      {
        name: 'preprocess',
        enforce: 'pre',
        preprocess(code) {
          events.push('preprocess');
          return `${code}\n{"c": 3}`;
        },
      },
      {
        name: 'tokens',
        tokens(lines) {
          events.push('tokens');
          const target = lines[0].find((token) => token.content === 'true');
          if (target) target.htmlStyle = { ...target.htmlStyle, 'font-weight': '700' };
          return lines;
        },
      },
      {
        name: 'span',
        span(node, line, col, lineElement, token) {
          events.push('span');
          node.properties['data-role'] = token.role;
          node.properties['data-line'] = String(line);
          node.properties['data-col'] = String(col);
        },
      },
      {
        name: 'line',
        line(node, line) {
          node.properties.class = 'line custom';
          node.properties['data-line'] = String(line);
        },
      },
      {
        name: 'code',
        code(node) {
          node.properties['data-code'] = 'yes';
        },
      },
      {
        name: 'pre',
        pre(node) {
          node.properties['data-pre'] = 'yes';
        },
      },
    ],
  });
  assert.ok(html.startsWith('<!--wrapped--><pre class="shiki sl-theme-base16-dark"'));
  assert.ok(html.includes('data-pre="yes"'));
  assert.ok(html.includes('data-code="yes"'));
  assert.equal((html.match(/class="line custom" data-line="\d+"/g) || []).length, 3);
  assert.ok(html.includes('data-line="3"'));
  assert.ok(html.includes('data-role="keyword.constant"'));
  assert.ok(html.includes('font-weight:700'));
  assert.equal(events[0], 'preprocess');
  assert.ok(events.includes('tokens'));
  assert.ok(events.includes('span'));
  assert.equal(events[events.length - 1], 'postprocess');

  // Async API accepts the same transformers, and HAST class helpers work.
  return highlighter.codeToHtml('{"a": 1}', {
    lang: 'json',
    transformers: [
      {
        name: 'class',
        pre(node) {
          this.addClassToHast(node, 'custom-pre');
        },
      },
    ],
  }).then((asyncHtml) => {
    assert.ok(asyncHtml.includes('class="shiki sl-theme-base16-dark custom-pre"'));
  });
}

async function testMultiThemeSupport() {
  const highlighter = makeHighlighter();
  highlighter.registerTheme('base16.light', LIGHT_THEME);
  const themes = { light: 'base16.light', dark: 'base16.dark' };
  const input = '{"a": [1, true]}';
  const result = highlighter.codeToTokensSync(input, { lang: 'json', themes });
  assert.ok(result.themeName.startsWith('shiki-themes '));
  assert.ok(result.themeName.includes('base16.light'));
  assert.ok(result.themeName.includes('base16.dark'));
  const trueToken = result.flatTokens.find((token) => token.content === 'true');
  assert.ok(trueToken);
  assert.ok(trueToken.htmlStyle.color);
  assert.ok(trueToken.htmlStyle['--shiki-dark'] !== undefined);
  assert.equal(trueToken.htmlStyle['--shiki-light'], undefined);

  const html = highlighter.codeToHtmlSync(input, { lang: 'json', themes });
  assert.ok(html.startsWith('<pre class="shiki shiki-themes base16.light base16.dark"'));
  assert.ok(html.includes('--shiki-dark:'));
  assert.ok(html.includes('--shiki-dark-bg:'));
  const asyncHtml = await highlighter.codeToHtml(input, { lang: 'json', themes });
  assert.ok(asyncHtml.startsWith('<pre class="shiki shiki-themes base16.light base16.dark"'));

  const noDefault = highlighter.codeToTokensSync(input, {
    lang: 'json',
    themes,
    defaultColor: false,
  });
  const noDefaultToken = noDefault.flatTokens.find((token) => token.content === 'true');
  assert.ok(noDefaultToken.htmlStyle['--shiki-light'] !== undefined);
  assert.ok(noDefaultToken.htmlStyle['--shiki-dark'] !== undefined);
  assert.equal(noDefaultToken.htmlStyle.color, undefined);

  const lightDark = highlighter.codeToTokensSync(input, {
    lang: 'json',
    themes,
    defaultColor: 'light-dark()',
  });
  const lightDarkToken = lightDark.flatTokens.find((token) => token.content === 'true');
  assert.ok(String(lightDarkToken.htmlStyle.color || '').startsWith('light-dark('));

  assert.throws(
    () => highlighter.codeToHtmlSync(input, { lang: 'json', themes: {} }),
    /themes/
  );
}

function testHighlighterLifecycle() {
  const highlighter = makeHighlighter();
  assert.equal(highlighter.getTheme('base16.dark').id, 'base16.dark');
  assert.equal(highlighter.getTheme('missing'), null);
  highlighter.setTheme('base16.dark');
  assert.ok(highlighter.codeToHtmlSync('{"a": 1}', { lang: 'json' }).includes('sl-theme-base16-dark'));
  highlighter.dispose();
  assert.throws(() => highlighter.codeToHtmlSync('{}', { lang: 'json' }), /disposed/);
}

async function main() {
  await testShikiTokensAndHtml();
  testPlaintextAndFallbacks();
  const noneDefault = await createHighlighter({ runtime: makeRuntime(), theme: 'none' });
  assert.ok(
    (await noneDefault.codeToHtml('{"a": 1}', { lang: 'json' })).startsWith('<pre class="shiki" tabindex="0">')
  );
  await testAliasesAndLoader();
  await testThemeBridge();
  testMarkdownIt();
  await testRemarkRehypeAstro();
  testPrism();
  await testTransformers();
  await testMultiThemeSupport();
  testHighlighterLifecycle();
  console.log('ts adapters ok');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
