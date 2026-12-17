# semalume-ts

TypeScript/JavaScript runtime for Semalume — wasm-backed (wasm-bindgen, Node target) compiled
package loader, semantic tokenizer, theme/presentation backends, and formatter.

## Build & test

```sh
# requires the wasm32-unknown-unknown Rust target
npm run build:wasm
npm test
```

## Usage

```js
const fs = require("fs");
const { Runtime } = require("semalume-ts");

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

Classes: `Runtime`, `Token`, `TokenStream`.

Runtime methods: `tokenize`, `tokenizeJson`, `renderHtml`, `renderAnsi`, `presentJson`,
`renderLatex`, `renderPdf` (Uint8Array), `renderDocx` (Uint8Array), `renderDocxXml`,
`semanticTokensJson(input, encoding)`, `editorTokensJson(input, encoding)`,
`formatJson(input, modelJson, mode, start, end, offset, typed, entry)`; static `renderCss`.
Legend and encodings: UTF-8 / UTF-16 / UTF-32 semantic tokens.
