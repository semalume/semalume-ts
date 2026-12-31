# semalume-ts

TypeScript/JavaScript runtime for Semalume — wasm-backed (wasm-bindgen; a Node target and a
browser/web target are both shipped) compiled package loader, semantic tokenizer,
theme/presentation backends, and formatter.

## Build & test

```sh
# requires the wasm32-unknown-unknown Rust target
npm ci
npm run build:wasm
npm test   # includes WASM size + startup/latency budgets (perf-budgets.json)
```

## Usage

```js
const fs = require("fs");
const { Runtime } = require("semalume");

// Compiled packages are build outputs (`semalume build`).
const grammar = fs.readFileSync("build/artifacts/languages/json/json.parg.json", "utf8");
const semantics = fs.readFileSync("build/artifacts/languages/json/json.smls.json", "utf8");
const theme = fs.readFileSync("build/artifacts/themes/example-flavor.smlt.json", "utf8");
const vocabulary = fs.readFileSync("grammars/vocabulary/semalume-vocabulary.json", "utf8");

const runtime = new Runtime(grammar, semantics);
const stream = runtime.tokenize('{"a": [1, true]}');
console.log(stream.language, stream.tokens.length, stream.canonicalJson);
console.log(stream.tokens[1].role, stream.tokens[1].modifiers);
console.log(runtime.renderHtml('{"a": 1}', theme));
```

Derived (flavor) themes are authored as `semalume_theme "<id>" { extends "<base>" ... }` and
compile to complete `semalume.theme` packages, so a flavor theme is passed directly as `theme`.

Classes: `Runtime`, `Token`, `TokenStream`, `StreamDiagnostic`, `SourceIdentity`, `Provenance`,
`SemanticStream`, `TokenLegend`, `SemanticTokens`, `EditorTokens`, `FormatEdit`, `FormatResult`,
`PresentationStyle`, `ThemeRef`, `ProfileRef`, `PresentationSpan`, `Presentation`, `CstNode`, `Cst`.

## Browser and Worker usage

The package ships the wasm-bindgen `web` build under `pkg-web/`; initialize it once, then use
the same facade from a browser module or a dedicated Worker. The wrapper fetches
`pkg-web/semalume_ts_bg.wasm` relative to its own URL, so no bundler-specific loader is needed
(bundlers just need to copy `pkg-web/*` as assets):

```js
// browser / worker (ESM)
import semalume, { createRuntime } from "semalume/web.mjs";

const runtime = await createRuntime(grammarJson, classificationJson);
runtime.tokenize('{"a": 1}');
```

`init(options)` is exported from the CommonJS entry too (for bundlers that prefer the CJS
facade), and is idempotent: calling it after initialization returns the same facade. Node
callers never need it — the nodejs build loads synchronously on first use.

Runtime methods: `tokenize`, `tokenizeJson`, `tokenizeBatch`, `tokenizeBatchJson`, `precompile`,
`renderHtml`, `renderAnsi`, `presentJson`, `renderLatex`, `renderPdf` (Uint8Array),
`renderDocx` (Uint8Array), `renderDocxXml`, `semanticTokensJson(input, encoding)`,
`editorTokensJson(input, encoding)`, `formatJson(input, modelJson, mode, start, end, offset, typed, entry)`;
static `renderCss`.
Legend and encodings: UTF-8 / UTF-16 / UTF-32 semantic tokens.

Typed result methods (no raw hash access): `semanticStream(input, entry)` → `SemanticStream`
(`source`, `provenance`, `tokens`, `diagnostics`, `id`, `reconstructs`), `semanticTokens(...)` /
`editorTokens(...)` → `SemanticTokens` / `EditorTokens` (`encoding`, `resultId`, `legend` →
`TokenLegend` with `typeName`/`modifierNames`, `data`), `present(...)` → `Presentation`
(`theme`, `profile`, `media`, `spans` → `PresentationSpan` with `style` → `PresentationStyle`),
`format(...)` → `FormatResult` (`edits` → `FormatEdit`, `formatted`, `changed`), and `cst(input,
entry)` → `Cst` (`rootNode`, `node(index)`, `nodeById(id)`, `childrenOf`, `text`, `complete`,
nodes → `CstNode` with `leaf`/`recovery`/`trivia`). `TokenStream.diagnostics` is an array of
`StreamDiagnostic`. The raw `*Json` methods remain for canonical JSON payloads.

## Bundles: browser and online editor runtime

`BundleLoader` loads a `semalume.bundle` manifest, resolves a language by id or alias
(including its embedded closure), verifies every artifact (exact-byte `file_sha256`,
content-addressed URL digest, canonical artifact checksums, vocabulary version/digest,
`runtime_compat`, schema major, embedded closure completeness), and constructs a
`Runtime`. It works with fetch + Web Crypto in the browser and with `file:` URLs,
`node:crypto`, preloaded data, and injectable storage in Node. No network access happens
unless a URL loader or an explicit `fetch` is used.

```js
const { BundleLoader, createBrowserStorage } = require("semalume");

// Browser: versioned cache in IndexedDB (Cache Storage / localStorage fallback).
const storage = createBrowserStorage();
const bundle = await BundleLoader.fromUrl(
  "https://www.semalume.org/data/bundles/1.0.0/semalume.bundle.json",
  { runtimeVersion: "0.1.4", storage }
);
const handle = await bundle.loadLanguage("json"); // id or alias; embedded closure loaded
const stream = handle.runtime.tokenize('{"a": 1}');
```

Preloaded / offline bundles need no fetch:

```js
const bundle = await BundleLoader.fromPreloaded({
  manifest, // semalume.bundle object or JSON text
  files: {  // paths relative to the bundle root (entry.files + vocabulary.path)
    "vocabulary.json": vocabularyText,
    "languages/json/json.package.json": packageText,
    "languages/json/json.parg.json": grammarText,
    "languages/json/json.smls.json": semanticsText,
  },
});
const handle = await bundle.loadLanguage("json");
```

In Node a bundle can also be read from a file URL, a manifest path, or a directory:
`BundleLoader.fromUrl(pathToFileURL(manifestPath).href)`,
`BundleLoader.fromPath(manifestPath)`, or `BundleLoader.fromDirectory(dir)`. Pass
`storage: new FileStorage(dir)` for a persistent
filesystem cache; the default is an in-memory store. Cache keys include the bundle
identity (`bundle_version` + manifest `checksum`): a new bundle version or checksum
discards the previous bundle's entries, and cached bytes are reverified on every load.

Errors are typed (`MissingArtifactError`, `ChecksumError`, `CompatibilityError`,
`ValidationError`, all `SemalumeError`): missing artifacts name the id/version and suggest
`semalume data install <id>`, compatibility failures name both versions
(runtime vs `runtime_compat`, bundle `vocabulary_version` vs vocabulary/semantics
documents, artifact `schema_version` vs supported major).

## Registers: user-defined keys and lazy downloads

A `semalume.register` document is a portable, platform-independent routing table
(`schema/register.schema.json` in `grammars`): it maps your own grammar, theme,
and formatting keys to artifact ids and decides where each key is fetched from.
Load the register from any URL or filesystem path (`semalume.register.json`);
loading it fetches only the register itself. A source's manifest/index and
artifact files are downloaded on first use of a key and verified by the same
rules as bundles (exact-byte `file_sha256`, content-addressed URL digests,
canonical artifact checksums, vocabulary version/digest, `runtime_compat`,
schema major, embedded closure). The same document works in browsers, Workers,
and Node.

```json
{
  "kind": "semalume.register",
  "schema_version": "1.0.0",
  "default_source": "official",
  "sources": {
    "official": { "kind": "registry", "index": "https://www.semalume.org/data/index.json" },
    "team": { "kind": "bundle", "manifest": "./data/semalume.bundle.json" }
  },
  "grammars": {
    "js": { "id": "javascript", "source": "official" },
    "corp": { "id": "corp-lang", "version": "^1.2.0", "source": "team" }
  },
  "themes": { "dark": { "id": "base16.dark", "source": "official" } },
  "formatting": { "adoc": "adoc" }
}
```

- `sources`: named descriptors. `bundle` points at a `semalume.bundle` manifest
  (optional `base_url` overrides relative file resolution); `registry` points
  at a `semalume.registry` index (optional `mirrors` base URLs are tried when
  the index or an artifact object is unavailable). A source may also be given
  inline on a binding: `{ "id": "json", "source": { "kind": "bundle", "manifest": "..." } }`.
- Bindings (`grammars`, `themes`, `formatting`): a key maps to an artifact id
  string (uses `default_source`) or `{ id?, version?, source? }`. `id` defaults
  to the key. `version` is an exact `x.y.z` or a collection constraint (`*`,
  comparators `>= <= > < = !=`, `^x.y.z`, `~x.y.z`, comma-separated
  conjunction). A key not listed resolves through `default_source` by artifact
  id, so listing every language is optional.
- Locations are URLs (`https://`, `file://`) or Node filesystem paths. Relative
  locations resolve against the register's own location (URL or path).
- An optional `checksum` over the canonical JSON of the register (minus
  `checksum`) is verified when present.

```js
const { RegisterLoader, createBrowserStorage } = require("semalume");

// Browser / Worker: fetch the register, download grammars/themes on demand.
const register = await RegisterLoader.fromUrl(
  "https://example.com/semalume.register.json",
  { storage: createBrowserStorage() }
);
const js = await register.loadGrammar("js"); // downloads only javascript (+ closure)
const theme = await register.loadTheme("dark");
const html = js.renderHtml("const x = 1", theme.text);
const formatting = await register.loadFormatting("adoc");
const formatted = js.formatJson("a+b", formatting.text);
```

In Node a register can be loaded from a filesystem path, a `file:` URL, or
preloaded data:

```js
const { RegisterLoader, FileStorage } = require("semalume");

const register = await RegisterLoader.fromPath("./semalume.register.json", {
  storage: new FileStorage("./.semalume-cache"), // optional persistent cache
});
const corp = await register.loadGrammar("corp");

// Offline: parsed register object + base location for relative sources.
const offline = await RegisterLoader.fromPreloaded(registerDocument, { baseUrl: "./" });
```

Each source is cached under its own namespace and active-bundle pointer, so a
register can mix several bundles/registries over one `FileStorage` or IndexedDB
store without one source invalidating another. `describe()` returns the
resolved key map, sources, and location. `RegistryLoader`
(`RegistryLoader.fromUrl(indexUrl, { mirrors })`) and `BundleLoader`
(`loadTheme`, `loadFormatting`, `loadLanguage(token, { version })`) are exported
for direct use. Errors are the same typed `SemalumeError` subclasses.

## Web Worker API

`worker.js` is both a Worker entry (it auto-installs the handler on `self.onmessage` when
loaded in a dedicated Worker global scope) and an importable handler module.
`createWorkerHandler()` can be driven directly in Node tests. Requests are
`{ id, op, ... }` and replies are `{ id, ok, result | error }`. Operations: `init`
(flat `{ grammarJson, classificationJson, language, embedded }`, `{ language, bundle:
{ manifest, files } }`, or a register: `{ register: RegisterLoader, language: key }`,
`{ registerUrl, grammarKey, fetch, storage }`, `{ registerDocument, baseUrl, fetch,
grammarKey }`), `tokenize` (`format`: `semantic-tokens` default, `editor-tokens`,
`tokens`, `stream`, `html`), `diagnostics`, `format`, `setLanguage` (bundle-backed or
register-backed workers; with a register the token is a register key), `info`, `ping`.

`WorkerClient.diagnostics(input)` returns the stream diagnostics array (for example
`parse-recovery` on malformed input) for an editor's diagnostics provider. `info()` reports
`register_key` for register-backed workers and `vocabulary_version` in all modes.

Main-thread client with debounced live editing:

```js
const { WorkerClient } = require("semalume");

const client = new WorkerClient(worker); // or WorkerClient.fromHandler(handler) in tests
await client.init({ language: "json", bundle: preloadedBundle });
const tokens = await client.tokenize('{"a": 1}'); // parsed semanticTokensJson payload
const live = client.createLiveTokenizer({
  waitMs: 100,
  onTokens: (result) => applySemanticTokens(result),
});
live.update(editorText, { entry: "main" }); // debounced; stale responses dropped
```

The handler performs no implicit network access; bundle fetching is explicit through the
loader configuration passed to the main thread or worker.

## Editor adapters

Plain-data adapters for CodeMirror 6 and Monaco (no new npm dependencies):

```js
const {
  toCodeMirrorRanges,
  formatEditsToCodeMirror,
  toMonacoSemanticTokens,
  toMonacoLegend,
  formatEditsToMonaco,
  htmlToTokenSegments,
  createLanguagePicker,
} = require("semalume");

// CodeMirror 6: ranges are { from, to, className, classNames, type, modifiers, ... }
// in UTF-16 offsets; feed them to Decoration.mark({ class: range.className }).
const ranges = toCodeMirrorRanges(runtime.semanticTokensJson(text), { input: text });
const { changes } = formatEditsToCodeMirror(runtime.formatJson(text), text);
// view.dispatch({ changes }); changes are [{ from, to, insert }]

// Monaco: semantic token data/legend for a DocumentSemanticTokensProvider
const monacoTokens = toMonacoSemanticTokens(runtime.editorTokensJson(text, "utf-16"));
// { legend: { tokenTypes, tokenModifiers }, data: Uint32Array, resultId }
const { edits } = formatEditsToMonaco(runtime.formatJson(text), text);
// edits are [{ range: { startLineNumber, startColumn, endLineNumber, endColumn }, text }]

// renderHtml -> offset-annotated segments (UTF-16 offsets, decoded text/classes)
const segments = htmlToTokenSegments(runtime.renderHtml(text, themeJson));

// Language picker from a bundle/loader manifest (+ aliases from package metadata)
const described = await bundle.describeLanguages();
const picker = createLanguagePicker(bundle, {
  metadata: Object.fromEntries(described.map((l) => [l.id, { title: l.title, aliases: l.aliases }])),
});
picker.options; // [{ value: "json", label: "JSON" }, ...]
picker.resolve("rb"); // resolved language id or null
```

Adapter notes: `toCodeMirrorRanges` requires `options.input`; it converts UTF-8/UTF-32
semantic token positions to UTF-16 offsets. `formatJson` edits use UTF-8 byte offsets;
pass the input text to convert them to CodeMirror UTF-16 offsets or Monaco 1-based
line/column ranges.

## Docs and browser adapters

Drop-in adapters for Shiki, Prism, Markdown-it, remark/rehype, Astro, and
streaming LLM fences are backed by the same highlighter core and artifacts.
See [docs/adapters.md](docs/adapters.md) for the full migration guide and
theme bridge notes.

```js
const {
  createHighlighter,
  codeToHtml,
  codeToTokens,
  markdownItPlugin,
  remarkSemalume,
  rehypeSemalume,
  astroSemalume,
  prismPlugin,
  prismHighlight,
  createFenceStream,
  parseFences,
  createCancellationToken,
} = require("semalume");

// Shiki-compatible surface (also `require("semalume/shiki")`):
const html = await codeToHtml('{"a": 1}', {
  runtime,                    // or loader / languages with compiled artifacts
  theme,                      // compiled .smlt.json (or themeBridge converts external themes)
  vocabulary,                 // semalume-vocabulary.json (loader supplies it)
  lang: "json",
});
const { tokens, flatTokens, rootStyle } = await codeToTokens('{"a": 1}', {
  runtime, theme, vocabulary, lang: "json",
});

// Markdown-it / remark / rehype / Astro integrations:
//   md.use(require("semalume/markdown-it"), { runtime, theme, vocabulary })
//   unified().use(remarkParse).use(remarkSemalume, options).use(remarkRehype)...
//   defineConfig({ integrations: [astroSemalume({ loader, langs, themes })] })

// Prism-compatible output and plugin (also `require("semalume/prism")`):
const prismHtml = prismHighlight('{"a": 1}', "json", { runtime, theme, vocabulary });
// prismPlugin(Prism, { runtime, theme, vocabulary }); // patched Prism.highlight

// Streaming fence tokenization with cancellation:
const stream = createFenceStream({ highlighter: highlighterInstance, token: createCancellationToken() });
stream.push("```json\n{\"a\": ");
stream.push("1}\n```\n");
stream.end();
stream.result().fences[0].tokens; // token-identical to codeToTokens of the fence code
```

`themeBridge` (a function or `{ importTheme }`) converts TextMate/VS Code/Prism
themes produced by the themes bridge into compiled `semalume.theme` artifacts.
`highlighter.themeCss()` exports the CSS projection for class-based styling.
The browser/ESM entry `web.mjs` exports the same adapter functions, keeping the
playground on the same API path.

Bundle-size and startup budgets for the wasm payload and adapters live in
`perf-budgets.json` and are enforced by `test/perf.test.cjs` in CI; the adapter
suite (`test/adapters.test.cjs`, `test/streaming.test.cjs`) exercises Shiki/Markdown-it/remark/rehype/Astro/Prism
pipelines and streaming fences with real runtimes and artifacts.

## Editor integration

`test/integration.test.cjs` is the end-to-end harness for the Metanorma online editor
pattern: a `RegisterLoader` over a versioned bundle feeds a worker through `WorkerClient`;
the flow covers lazy register load, worker `init` with a register key, semantic tokens,
diagnostics, formatting with the register-loaded formatting model, HTML theme rendering
with the register-loaded theme, `setLanguage` by register key, and cache reuse across
editor sessions sharing one storage. Run it with `npm test` or
`node test/integration.test.cjs`.

## Release verification and provenance

Every GitHub release publishes the npm tarball, `SHA256SUMS`, and an SPDX
SBOM when the dependency graph is available; the release workflow attests each
of them with GitHub artifact attestations (Sigstore bundle, SLSA build
provenance predicate `https://slsa.dev/provenance/v1`). The npm package itself
is published with `npm publish --provenance`. Verify a download or the
registry entry before installing:

```sh
sha256sum -c SHA256SUMS --ignore-missing
gh attestation verify semalume-<version>.tgz --repo semalume/semalume-ts
gh attestation verify SHA256SUMS --repo semalume/semalume-ts

npm view semalume@<version> dist.integrity
npm view semalume@<version> dist.attestations
npm audit signatures
```

The wasm payload is built with Rust 1.100.1 pinned, `SOURCE_DATE_EPOCH=0`,
`CARGO_INCREMENTAL=0`, and path remapping, from the pinned `semalume-rs`
`v0.1.41` sibling tag. The npm tarball produced by `npm pack` is not yet
verified bit-reproducible. See `semalume/.github/PROVENANCE.md` for the
organization policy, the release provenance gate, and the documented
limitations.
