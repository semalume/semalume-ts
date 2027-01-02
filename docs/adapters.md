# Browser and docs adapters

`semalume` ships drop-in adapters for the browser and documentation pipelines
on top of the same wasm runtime and compiled Semalume artifacts:

- a Shiki-shaped `codeToHtml` / `codeToTokens` / `createHighlighter` surface;
- Markdown-it, remark, rehype, and Astro integrations;
- a Prism plugin and Prism-compatible token HTML;
- streaming fence tokenization with cancellation;
- theme interop hooks for the themes bridge.

Every adapter shares one highlighter core (`highlighter.js`), so a URL, AST, or
fence highlighted through any adapter produces the same tokens and HTML as
`Runtime` itself. The package adds no runtime dependencies: wasm is the only
payload, and adapters are plain JavaScript.

## Quick start

Compiled artifacts come from `semalume build` or a `semalume.bundle` /
`semalume.registry` through `BundleLoader` / `RegisterLoader`:

```js
const fs = require("fs");
const { SemalumeHighlighter, BundleLoader, createHighlighter } = require("semalume");

// Node with local artifacts:
const highlighter = new SemalumeHighlighter({
  runtime: new Runtime(grammarJson, classificationJson),
  theme: themeJson,          // compiled .smlt.json semalume.theme
  vocabulary: vocabularyJson,
});

// Or with a versioned bundle / register (also works in browsers):
const bundle = await BundleLoader.fromUrl("https://www.semalume.org/data/bundles/1.0.0/semalume.bundle.json");
const loader = await createHighlighter({
  loader: bundle,
  langs: ["json"],
  themes: ["base16.dark"],
});
```

`theme` and `vocabulary` are required for resolved inline styles (the same
inputs `Runtime.presentJson` and `Runtime.renderCss` use). A loader supplies
the vocabulary automatically; without one, the adapters fall back to
class-based spans (`.sl-*`), so output still renders with `Runtime.renderCss`.

## Shiki migration

The Shiki import surface is available from the package root and from the
`semalume/shiki` subpath:

```js
const { codeToHtml, codeToTokens, createHighlighter } = require("semalume/shiki");
```

| Shiki | Semalume |
| --- | --- |
| `createHighlighter({ themes, langs })` | `createHighlighter({ loader, themes: [...], langs: [...] })`, or pass compiled artifacts directly (`theme`, `languages`, `runtime`) |
| `codeToHtml(code, { lang, theme, ... })` | Same signature and `await`; returns `<pre class="shiki sl-theme-<theme>">` HTML with inline styles and `sl-*` classes |
| `codeToTokens(code, { lang, theme })` | Same return shape `{ tokens, flatTokens, fg, bg, themeName, rootStyle, ... }`; tokens also carry `role`, `modifiers`, `language`, `classes` |
| `codeToTokensBase(code, options)` | Returns the `ThemedToken[][]` lines |
| `getHighlighter` (deprecated) | Alias of `createHighlighter` |
| `bundledThemes` / `bundledLanguages` | Not bundled: load from a Semalume bundle/register (`loader`), or preload artifact JSON |
| Theme names like `"nord"`, `"github-dark"` | Compiled `semalume.theme` artifacts, or a `themeBridge` hook (see below) that converts TextMate/VS Code themes |
| `lang: "js"`, `"ts"`, `"py"` | Loaded language ids, package aliases from the loader, configured `aliases`, and common built-in aliases (`js` → `javascript`, `ts` → `typescript`, `py` → `python`, `rb` → `ruby`, `md` → `markdown`, ...) |
| `lang: "text"` / `"plaintext"` | Plaintext lines, no styling spans |
| `theme: "none"` | Unstyled, class-less output with line structure |
| `transformers` | Supported (`preprocess`, `tokens`, `span`, `line`, `code`, `pre`, `root`, `postprocess`, `enforce` ordering, and `this.addClassToHast`) |
| `themes: { light, dark }` (multi-theme CSS variables) | Supported (`defaultColor`, `colorsRendering`, `cssVariablePrefix`); emits `shiki-themes` classes and `--shiki-<name>` / `--shiki-<name>-bg` variables |

Synchronous variants `codeToHtmlSync` / `codeToTokensSync` are exported for
synchronous pipelines (Markdown-it). They require languages and themes to be
loaded already. `codeToHtml` / `codeToTokens` load languages and themes through
the configured loader on demand.

Notes:

- Token `offset` is the global UTF-16 code-unit offset into the input code.
- `fontStyle` uses Shiki's bitmask (1 italic, 2 bold, 4 underline,
  8 strikethrough); `htmlStyle` is the resolved style map.
- The root element is `<pre class="shiki sl-theme-<safe-theme-id>"
  style="background-color:...;color:..." tabindex="0">`; `rootStyle: false`,
  `rootStyle: "..."`, `tabindex: false`, `codeClass`, and `includeClasses`
  are supported.
- `<code>` content is a sequence of `<span class="line">` elements separated by
  newlines; token spans carry both inline `style` and Semalume `sl-*` classes.
- `codeToHtml` / `codeToTokens` require a theme (defaults to the first loaded
  theme). Pass `theme: "none"` for unstyled output.

### Migration recipe

```diff
- const { codeToHtml } = await import("shiki");
- const highlighter = await createHighlighter({ themes: ["nord"], langs: ["javascript"] });
- const html = await highlighter.codeToHtml(code, { lang: "javascript", theme: "nord" });
+ const { createHighlighter } = require("semalume/shiki");
+ const highlighter = await createHighlighter({
+   loader,                       // BundleLoader / RegisterLoader over Semalume bundles
+   langs: ["javascript"],
+   themes: ["base16.dark"],      // a compiled Semalume theme
+ });
+ const html = await highlighter.codeToHtml(code, { lang: "javascript", theme: "base16.dark" });
```

For an existing TextMate/VS Code theme, convert it with the themes repository
importers (or the bidirectional bridge from themes#27) and pass the compiled
theme artifact, or wire a `themeBridge` hook.

### Transformers and dual-theme output

Shiki transformer hooks run against HAST-shaped nodes:

```js
const html = await highlighter.codeToHtml(code, {
  lang: "javascript",
  theme: "base16.dark",
  transformers: [
    {
      name: "line-numbers",
      line(node, line) {
        node.properties["data-line"] = String(line);
      },
    },
    {
      name: "wrap",
      enforce: "post",
      postprocess(output) {
        return `<!-- highlighted -->${output}`;
      },
    },
  ],
});

const dual = await highlighter.codeToHtml(code, {
  lang: "javascript",
  themes: { light: "base16.light", dark: "base16.dark" },
});
```

Supported hooks are `preprocess`, `tokens`, `span`, `line`, `code`, `pre`,
`root`, and `postprocess`, with `enforce: "pre" | "post"` ordering and
`this.addClassToHast()`. Dual-theme output emits `shiki-themes` classes and
`--shiki-<name>` / `--shiki-<name>-bg` CSS variables; pass `defaultColor: false`
for variables only or `defaultColor: "light-dark()"` for native `light-dark()`.

## Prism migration

```js
const { prismHighlight, prismPlugin } = require("semalume");
// or: const { prismPlugin } = require("semalume/prism");
```

- `prismHighlight(code, language, options)` returns Prism-compatible HTML:
  `<span class="token keyword">...</span>` etc., so existing Prism CSS themes
  style Semalume tokens directly. Token classes follow the reverse of
  `grammars/mapping/ecosystem/prism-tokens.tsv` (`keyword.constant` → `boolean`,
  `entity.name.function` → `function`, `string.regexp` → `regex`, ...).
- `prismPlugin(Prism, options)` installs over an existing Prism instance:
  - replaces `Prism.highlight` so configured Semalume languages
    (`language`, `resolved.id`, and `options.languages`) render through
    `prismHighlight`;
  - registers empty placeholder grammars in `Prism.languages` for Semalume
    languages Prism does not know (e.g. `json` in the default bundle) so
    `Prism.highlightElement` / `highlightAll` still dispatch;
  - leaves Prism's own output untouched for languages Semalume does not
    resolve;
  - returns `{ Prism, highlighter, highlight, uninstall }`; `uninstall()`
    restores the original `Prism.highlight` and removes placeholders.

Prism `before-highlight` / `after-highlight` / `complete` hooks still run
because `Prism.highlightElement` is not replaced. Prism themes can also be
imported into Semalume with `themes/tools/import_prism.rb`.

```diff
- const html = Prism.highlight(code, Prism.languages.javascript, "javascript");
+ const { prismPlugin } = require("semalume/prism");
+ prismPlugin(Prism, { runtime, theme, vocabulary });
+ const html = Prism.highlight(code, Prism.languages.javascript, "javascript");
```

## Markdown-it

```js
const MarkdownIt = require("markdown-it");
const markdownItSemalume = require("semalume/markdown-it"); // or require("semalume").markdownItPlugin

const md = new MarkdownIt();
md.use(markdownItSemalume, {
  runtime,
  theme,
  vocabulary,
  aliases: { j: "json" },
  defaultLanguage: "json", // optional, for fences with no info string
});
md.render("```j title=x\n{\"a\": 1}\n```\n");
```

The plugin sets `md.options.highlight` and exposes `md.semalume`. The first
word of the fence info string selects the language; the rest is treated as
meta and ignored. Unknown or missing languages fall back to markdown-it's
default escaping, or to a pre-existing `md.options.highlight` when one was
configured before the plugin. Markdown-it's `highlight` hook is synchronous:
preload languages/themes with `createHighlighter({ loader, langs, themes })`
and pass that highlighter in `options.highlighter`.

## remark, rehype, and Astro

```js
const {
  remarkSemalume,
  rehypeSemalume,
  astroSemalume,
} = require("semalume");
```

- `remarkSemalume(options)` is a remark plugin: it transforms mdast `code`
  nodes with a loaded language into highlighted `pre > code` hast trees via
  `data.hName` / `hProperties` / `hChildren`, without extra dependencies.
  Unknown or plaintext languages are left unchanged.
- `rehypeSemalume(options)` is a rehype plugin: it replaces
  `<pre><code class="language-*">` (also `lang-*` or `data-language`) elements
  with the same highlighted tree, preserving unrelated attributes and skipping
  already highlighted (`class="shiki"`) blocks.
- `astroSemalume(options)` returns an Astro integration:

  ```js
  // astro.config.mjs
  import astroSemalume from "semalume/astro.js";
  export default defineConfig({
    integrations: [
      astroSemalume({
        loader,                 // optional; languages/themes are preloaded in the hook
        langs: ["json"],
        themes: ["base16.dark"],
        mode: "remark",         // "remark" (default), "rehype", or "both"
      }),
    ],
  });
  ```

  Its `astro:config:setup` hook preloads async loaders and registers the
  remark/rehype plugin through `updateConfig({ markdown: { ... } })`. The same
  plugin pair can be used directly in a unified pipeline (`remark-parse` →
  `remark-rehype` → `rehype-stringify`).

Example pipeline:

```js
const { unified } = require("unified");
const remarkParse = require("remark-parse").default;
const remarkRehype = require("remark-rehype").default;
const rehypeStringify = require("rehype-stringify").default;

const html = String(
  await unified()
    .use(remarkParse)
    .use(remarkSemalume, { runtime, theme, vocabulary })
    .use(remarkRehype)
    .use(rehypeStringify)
    .process(markdown)
);
```

## Streaming fence tokenization and cancellation

```js
const {
  createFenceStream,
  parseFences,
  consumeFenceStream,
  createCancellationToken,
  CancelledError,
} = require("semalume");

const token = createCancellationToken();
const stream = createFenceStream({
  highlighter,                 // SemalumeHighlighter (or runtime/theme/vocabulary options)
  token,                       // optional; AbortSignal via { signal } also works
  defaultLanguage: "json",     // optional, for fences with no info string
  onEvent(event) {
    if (event.type === "fence-update") render(event.html);
  },
});

for (const chunk of llmChunks) stream.push(chunk);
stream.end();

const { text, fences, cancelled } = stream.result();
```

Events:

- `fence-open`: emitted when a fence opener line is complete, with parsed
  `info`, `infoLanguage`, `meta`, resolved `language`, `languageResolved`,
  `plaintext`, `unresolvedLanguage`, `delimiter`, and offsets.
- `fence-update`: emitted after a push that commits fence content; carries
  the current `code`, flat `tokens`, `lines`, and `html` (same shape as
  `codeToHtml`/`codeToTokens` output for that code).
- `fence-close`: emitted when the closing fence completes (or at `end()` for
  an unterminated fence, with `closed: false`, `unterminated: true`); carries
  the final token-identical `tokens`, `lines`, and `html`.
- `text`: complete non-fence lines outside fences.

`parseFences(markdown, options)` runs the same state machine over a complete
string and returns `{ text, fences, cancelled, ended, cancelReason }`.
`consumeFenceStream(source, options)` drives the stream from an iterable or
async iterable of chunks and rejects with `CancelledError` when cancelled.

### Partial info strings and closing fences

Fence openers (and candidate closing-fence lines inside a fence) are buffered
per line. A partial info string such as `` ```javascr `` is exposed as
`stream.pendingInfo` and never resolved early; an ambiguous prefix does not
commit to a language until the line terminator arrives. The same applies to
lines inside a fence that could still become a closing fence: they are held
until the line ends, so every emitted snapshot reflects exactly the committed
code. Closing fences support CommonMark's rules: up to three spaces of indent,
the same fence character, at least as many characters as the opener, trailing
spaces/tabs, and CRLF line endings. A backtick fence's info string may not
contain a backtick.

### Token identity and the core streaming API

The current Rust core exposes snapshot tokenization; the streaming semantic
token API is tracked in semalume-rs#145 and is not exposed by the wasm binding
yet. This module therefore drives the state machine itself and, for each
committed fence prefix, re-tokenizes that prefix through the same highlighter
surface (`Runtime.tokenize` / `Runtime.presentJson`, wrapped by
`codeToTokensSync` and `renderTokensHtml`). Consequently:

- every fence snapshot is token-identical to `codeToTokens` /
  `codeToHtml` of `fence.code` (tests assert deep equality, including against
  the runtime's own token stream);
- updates are O(prefix) per pushed chunk rather than incremental; when the
  wasm binding exposes the core streaming API, only
  `FenceStream._computeContent` changes to call it — the event, snapshot,
  cancellation, and token-identity contract stays the same.

Cancellation:

- `createCancellationToken()` returns `{ cancelled, cancel(reason), onCancel,
  throwIfCancelled }`; `CancellationToken.from(abortSignal)` adapts an
  `AbortSignal`.
- Cancelling stops all further events immediately (including during an event
  callback) and makes later `push` / `end` calls return no events. The last
  emitted snapshot remains available in `stream.result()` and is token-identical
  to full tokenization of its `code`. `consumeFenceStream` rejects with
  `CancelledError` (`code: "cancelled"`), including while waiting for the next
  chunk.
- Unknown or unloaded languages never fail the stream: the fence is emitted as
  `plaintext` with `languageResolved: false` and `unresolvedLanguage` set.

## Theme bridge interop

Semalume keeps styles in compiled `semalume.theme` artifacts. The themes
repository owns conversion to/from TextMate/VS Code and Prism themes
(`themes/tools/import_tmtheme.rb`, `themes/tools/import_prism.rb`, and the
bidirectional bridge in themes#27). The adapters expose two hooks for that
bridge:

1. **Import hook** — pass a non-Semalume theme as `theme` (for example a Shiki
   theme JSON object, a `.tmTheme` XML string, or a Prism CSS string) and
   provide `themeBridge`:

   ```js
   const highlighter = new SemalumeHighlighter({
     runtime,
     vocabulary,
     themeBridge: {
       // Sync or async; must return a compiled semalume.theme artifact (object or JSON).
       importTheme: (externalTheme, { name }) => bridge.convert(externalTheme),
     },
   });
   await highlighter.codeToHtml(code, { lang: "json", theme: shikiThemeObject });
   ```

   `themeBridge` may be a function or an object with `importTheme` (or
   `convertTheme`). Results are cached per theme object/string. Without a
   bridge, passing a non-Semalume theme raises a `ValidationError` explaining
   the conversion path. A Semalume theme artifact can always be passed directly
   and needs no bridge.

2. **CSS export** — `highlighter.themeCss(theme?, options?)` returns the
   theme's CSS projection (`.sl-root`, role and modifier classes) from
   `Runtime.renderCss`, for pages that prefer class-based styling. Prism
   output already uses `.token.*` classes so Prism CSS themes work unchanged.

The playground and browser pages use the same API path through `web.mjs`
(named exports for `createHighlighter`, `codeToHtml`, `createFenceStream`,
`prismHighlight`, and the Markdown/Astro adapters) and the `pkg-web/` wasm
build.

## Bundle-size and startup budgets

`perf-budgets.json` publishes the budgets enforced by `test/perf.test.cjs` in
CI (`npm test`):

| Budget | Value |
| --- | --- |
| `wasm_bytes` | 6,291,456 bytes |
| `wasm_gzip_bytes` | 1,700,000 bytes |
| `cold_wasm_compile_ms` | 5,000 ms |
| `first_tokenize_ms` | 3,000 ms |
| `warm_tokenize_ms` | 1,500 ms |
| `adapter_js_bytes` | 131,072 bytes |
| `adapter_js_gzip_bytes` | 40,960 bytes |
| `adapter_first_highlight_ms` | 2,500 ms |
| `adapter_warm_highlight_ms` | 500 ms |
| `adapter_stream_chunk_ms` | 1,000 ms |

The adapter JS budget covers `highlighter.js`, `shiki.js`, `streaming.js`,
`markdown.js`, `markdown-it.js`, `astro.js`, and `prism.js`; the test also
asserts the adapters require no external npm packages. Startup/latency budgets
measure the first and warm `codeToHtmlSync` call and the average
`fence-update` cost through the streaming wrapper. Values are measured on CI
runners; budgets include headroom for slower runners.

## Adapter limitations

- No `output: "ansi"`/ANSI language mode (use `Runtime.renderAnsi` directly for
  ANSI).
- Markdown-it's `highlight` hook is synchronous; asynchronous loaders must be
  preloaded through `createHighlighter()`.
- The remark plugin rewrites highlighted `code` nodes to a `semalumeCode`
  mdast node, so later mdast plugins expecting `code` nodes will not see them.
- Streaming re-tokenizes the committed fence prefix per update (see the core
  streaming API note above).
