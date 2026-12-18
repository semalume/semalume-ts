'use strict';

const assert = require('node:assert/strict');

const {
  Runtime,
  BundleLoader,
  decodeSemanticTokens,
  toCodeMirrorRanges,
  toMonacoLegend,
  toMonacoSemanticTokens,
  toMonacoEditorTokens,
  formatEditsToCodeMirror,
  formatEditsToMonaco,
  htmlToTokenSegments,
  renderHtmlToCodeMirrorRanges,
  createLanguagePicker,
} = require('../index.js');
const fixture = require('./fixture.cjs');

function makeRuntime() {
  const base = fixture.loadBaseTexts();
  return new Runtime(base.grammarText, base.semanticsText);
}

function applyCodeMirrorChanges(input, changes) {
  const sorted = [...changes].sort((left, right) => right.from - left.from);
  let out = input;
  for (const change of sorted) {
    out = out.slice(0, change.from) + change.insert + out.slice(change.to);
  }
  return out;
}

function testDecodeAndCodeMirrorRanges() {
  const runtime = makeRuntime();
  const input = '{"a": 1}';
  const decoded = decodeSemanticTokens(runtime.semanticTokensJson(input));
  assert.equal(decoded.encoding, 'utf-16');
  assert.equal(decoded.tokens.length, 6);
  assert.deepEqual(
    decoded.tokens.map((token) => [token.line, token.character, token.length, token.type]),
    [
      [0, 0, 1, 'punctuation'],
      [0, 1, 3, 'variable'],
      [0, 4, 1, 'punctuation'],
      [0, 5, 1, 'text'],
      [0, 6, 1, 'number'],
      [0, 7, 1, 'punctuation'],
    ]
  );

  const ranges = toCodeMirrorRanges(runtime.semanticTokensJson(input), { input });
  assert.equal(ranges.length, 6);
  assert.deepEqual(
    ranges.map((range) => input.slice(range.from, range.to)),
    ['{', '"a"', ':', ' ', '1', '}']
  );
  assert.deepEqual(
    ranges.map((range) => range.type),
    ['punctuation', 'variable', 'punctuation', 'text', 'number', 'punctuation']
  );
  assert.equal(ranges[0].className, 'sl-punctuation');
  assert.deepEqual(ranges[0].classNames, ['sl-punctuation']);
  assert.equal(ranges[1].from, 1);
  assert.equal(ranges[1].to, 4);
  assert.equal(ranges[1].length, 3);

  // Synthetic payload with modifiers and custom class prefix.
  const synthetic = {
    kind: 'semalume.semantic-tokens',
    encoding: 'utf-16',
    resultId: 'r',
    legend: {
      tokenTypes: ['keyword', 'string'],
      tokenModifiers: ['declaration', 'readonly'],
    },
    data: [0, 0, 3, 0, 1 | (1 << 1), 0, 4, 2, 1, 0],
  };
  const syntheticDecoded = decodeSemanticTokens(synthetic);
  assert.deepEqual(syntheticDecoded.tokens[0].modifiers, ['declaration', 'readonly']);
  assert.deepEqual(syntheticDecoded.tokens[1].modifiers, []);
  const syntheticRanges = toCodeMirrorRanges(synthetic, { input: 'abc xde', classPrefix: 'tok-' });
  assert.equal(syntheticRanges.length, 2);
  assert.equal(syntheticRanges[0].from, 0);
  assert.equal(syntheticRanges[0].to, 3);
  assert.equal(syntheticRanges[0].className, 'tok-keyword tok-mod-declaration tok-mod-readonly');
  assert.equal(syntheticRanges[1].from, 4);
  assert.equal(syntheticRanges[1].to, 6);
  assert.equal(syntheticRanges[1].className, 'tok-string');

  assert.throws(() => toCodeMirrorRanges(synthetic), /requires options\.input/);
}

function testEncodingConversions() {
  const runtime = makeRuntime();
  const input = '{"é": "😀", "a": 1}';
  const expected = toCodeMirrorRanges(runtime.semanticTokensJson(input, 'utf-16'), { input });
  assert.ok(expected.length > 0);
  for (const encoding of ['utf-8', 'utf-32']) {
    const json = runtime.semanticTokensJson(input, encoding);
    const decoded = decodeSemanticTokens(json);
    assert.equal(decoded.encoding, encoding);
    const ranges = toCodeMirrorRanges(json, { input });
    assert.deepEqual(
      ranges.map((range) => [range.from, range.to, range.type]),
      expected.map((range) => [range.from, range.to, range.type]),
      `ranges for ${encoding} match utf-16`
    );
    assert.equal(ranges.map((range) => input.slice(range.from, range.to)).join(''), input);
  }
  const decodedUtf8Tokens = decodeSemanticTokens(runtime.semanticTokensJson(input, 'utf-8')).tokens;
  const decodedUtf16Tokens = decodeSemanticTokens(runtime.semanticTokensJson(input, 'utf-16')).tokens;
  assert.notDeepEqual(
    decodedUtf8Tokens.map((token) => token.length),
    decodedUtf16Tokens.map((token) => token.length)
  );
}

function testMonacoFormats() {
  const runtime = makeRuntime();
  const input = '{"a": 1}';
  const editorJson = runtime.editorTokensJson(input);
  const editorPayload = JSON.parse(editorJson);
  const monaco = toMonacoSemanticTokens(editorJson);
  assert.ok(monaco.data instanceof Uint32Array);
  assert.deepEqual(Array.from(monaco.data), editorPayload.data);
  assert.deepEqual(monaco.legend, editorPayload.legend);
  assert.equal(monaco.resultId, editorPayload.resultId);

  const semanticJson = runtime.semanticTokensJson(input);
  const semanticMonaco = toMonacoEditorTokens(semanticJson);
  assert.deepEqual(Array.from(semanticMonaco.data), JSON.parse(semanticJson).data);
  assert.deepEqual(toMonacoLegend(semanticJson), JSON.parse(semanticJson).legend);
  assert.deepEqual(toMonacoLegend(editorJson), editorPayload.legend);
}

function testFormatAdapters() {
  const runtime = makeRuntime();

  // CodeMirror changes (ASCII).
  const asciiInput = '{"a":1}';
  const asciiFormat = runtime.formatJson(asciiInput);
  const asciiCm = formatEditsToCodeMirror(asciiFormat);
  assert.equal(asciiCm.changes.length, 1);
  assert.deepEqual(asciiCm.changes[0], { from: 5, to: 7, insert: ' 1}\n' });
  assert.equal(applyCodeMirrorChanges(asciiInput, asciiCm.changes), JSON.parse(asciiFormat).formatted);
  assert.equal(asciiCm.formatted, '{"a": 1}\n');

  // Byte offsets -> UTF-16 offsets (é is 2 bytes, 1 UTF-16 unit).
  const unicodeInput = '{"é":1}';
  const unicodeFormat = runtime.formatJson(unicodeInput);
  const unicodePayload = JSON.parse(unicodeFormat);
  assert.equal(unicodePayload.edits[0].start, 6);
  assert.equal(unicodePayload.edits[0].end, 8);
  const unicodeCm = formatEditsToCodeMirror(unicodeFormat, unicodeInput);
  assert.deepEqual(unicodeCm.changes, [{ from: 5, to: 7, insert: ' 1}\n' }]);
  assert.equal(applyCodeMirrorChanges(unicodeInput, unicodeCm.changes), unicodePayload.formatted);

  const emojiInput = '{"😀":1}';
  const emojiFormat = runtime.formatJson(emojiInput);
  const emojiCm = formatEditsToCodeMirror(emojiFormat, emojiInput);
  assert.deepEqual(emojiCm.changes, [{ from: 6, to: 8, insert: ' 1}\n' }]);
  assert.equal(applyCodeMirrorChanges(emojiInput, emojiCm.changes), JSON.parse(emojiFormat).formatted);

  // Monaco ranges (1-based line/column in UTF-16 units).
  const asciiMonaco = formatEditsToMonaco(asciiFormat, asciiInput);
  assert.deepEqual(asciiMonaco.edits, [
    {
      range: { startLineNumber: 1, startColumn: 6, endLineNumber: 1, endColumn: 8 },
      text: ' 1}\n',
    },
  ]);
  const unicodeMonaco = formatEditsToMonaco(unicodeFormat, unicodeInput);
  assert.deepEqual(unicodeMonaco.edits[0].range, {
    startLineNumber: 1,
    startColumn: 6,
    endLineNumber: 1,
    endColumn: 8,
  });

  const multilineInput = '{\n"a":1\n}';
  const multilineFormat = runtime.formatJson(multilineInput);
  const multilineCm = formatEditsToCodeMirror(multilineFormat, multilineInput);
  assert.equal(
    applyCodeMirrorChanges(multilineInput, multilineCm.changes),
    JSON.parse(multilineFormat).formatted
  );
  const multilineMonaco = formatEditsToMonaco(multilineFormat, multilineInput);
  assert.deepEqual(multilineMonaco.edits[0].range, {
    startLineNumber: 1,
    startColumn: 2,
    endLineNumber: 3,
    endColumn: 2,
  });

  assert.throws(() => formatEditsToMonaco(asciiFormat), /requires the input text/);
}

function testHtmlSegments() {
  const runtime = makeRuntime();
  const themeText = fixture.readText('build/artifacts/themes/example-flavor.smlt.json');
  const input = '{"a": [1, true]}';
  const html = runtime.renderHtml(input, themeText);
  const segments = htmlToTokenSegments(html);
  assert.equal(segments.map((segment) => segment.text).join(''), input);
  let expectedFrom = 0;
  for (const segment of segments) {
    assert.equal(segment.from, expectedFrom);
    assert.equal(segment.to, segment.from + segment.text.length);
    expectedFrom = segment.to;
  }
  const first = segments[0];
  assert.equal(first.text, '{');
  assert.deepEqual(first.classes, ['sl-punctuation']);
  assert.equal(first.className, 'sl-punctuation');
  const keySegment = segments.find((segment) => segment.text === '"a"');
  assert.ok(keySegment);
  assert.ok(keySegment.classes.includes('sl-entity-name-label'));
  const trueSegment = segments.find((segment) => segment.text === 'true');
  assert.ok(trueSegment);
  assert.ok(trueSegment.classes.includes('sl-keyword-constant'));
  assert.deepEqual(renderHtmlToCodeMirrorRanges(html), segments);
}

async function testLanguagePicker() {
  const built = await fixture.buildBundle({ languages: ['json', 'outer'] });
  const loader = await BundleLoader.fromPreloaded(built);
  const described = await loader.describeLanguages();
  const metadata = Object.fromEntries(
    described.map((item) => [item.id, { title: item.title, aliases: item.aliases }])
  );
  const picker = createLanguagePicker(loader, { metadata });
  assert.deepEqual(picker.languages.map((language) => language.id), ['json', 'outer']);
  assert.equal(picker.resolve('json'), 'json');
  assert.equal(picker.resolve('JSON'), 'json');
  assert.equal(picker.resolve('outeralias'), 'outer');
  assert.equal(picker.resolve('OT'), 'outer');
  assert.equal(picker.resolve('unknown'), null);
  assert.equal(picker.resolve(''), null);
  const outer = picker.byId('outer');
  assert.equal(outer.label, 'Outer');
  assert.deepEqual(outer.embedded, ['json']);
  assert.deepEqual(picker.aliasesFor('outer'), ['outeralias', 'ot']);
  assert.deepEqual(picker.options, [
    { value: 'json', label: 'JSON' },
    { value: 'outer', label: 'Outer' },
  ]);
  assert.equal(picker.byId('missing'), null);

  const plain = createLanguagePicker({ languages: [{ id: 'ruby', version: '1.0.0', aliases: ['rb'] }] });
  assert.equal(plain.resolve('rb'), 'ruby');
  assert.equal(plain.resolve('RUBY'), 'ruby');
  const withExtraAliases = createLanguagePicker(
    built.manifest,
    { aliases: { js: 'json' }, metadata: { json: { aliases: ['j'] } } }
  );
  assert.equal(withExtraAliases.resolve('js'), 'json');
  assert.equal(withExtraAliases.resolve('j'), 'json');
}

async function main() {
  testDecodeAndCodeMirrorRanges();
  testEncodingConversions();
  testMonacoFormats();
  testFormatAdapters();
  testHtmlSegments();
  await testLanguagePicker();
  console.log('ts editor ok');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
