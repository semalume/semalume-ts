'use strict';

// Editor adapters for CodeMirror 6 and Monaco (plain data structures only, no
// new npm dependencies). Converts the runtime's semantic token payloads
// (semanticTokensJson / editorTokensJson), formatting edits (formatJson), and
// rendered HTML (renderHtml) into editor-friendly structures, plus a
// language-picker helper for bundle manifests / language lists.

function parsePayload(value, label) {
  if (typeof value === 'string') {
    try {
      return JSON.parse(value);
    } catch (error) {
      throw new TypeError(`invalid ${label} JSON: ${error.message}`);
    }
  }
  if (!value || typeof value !== 'object') {
    throw new TypeError(`${label} must be an object or JSON string`);
  }
  return value;
}

function normalizeSemanticPayload(value) {
  const payload = parsePayload(value, 'semantic tokens');
  if (
    !payload.legend ||
    !Array.isArray(payload.legend.tokenTypes) ||
    !Array.isArray(payload.legend.tokenModifiers)
  ) {
    throw new TypeError('semantic tokens payload requires legend.tokenTypes and legend.tokenModifiers');
  }
  const rawData = payload.data;
  if (!rawData || typeof rawData.length !== 'number' || rawData.length % 5 !== 0) {
    throw new TypeError('semantic tokens payload data must be an array of 5-tuples');
  }
  return {
    payload,
    data: Array.from(rawData),
    tokenTypes: payload.legend.tokenTypes.slice(),
    tokenModifiers: payload.legend.tokenModifiers.slice(),
  };
}

function decodeSemanticTokens(value) {
  const { payload, data, tokenTypes, tokenModifiers } = normalizeSemanticPayload(value);
  const tokens = [];
  let line = 0;
  let character = 0;
  for (let index = 0; index < data.length; index += 5) {
    const deltaLine = data[index];
    const deltaStart = data[index + 1];
    const length = data[index + 2];
    const typeIndex = data[index + 3];
    const modifierMask = data[index + 4];
    if (deltaLine > 0) {
      line += deltaLine;
      character = deltaStart;
    } else {
      character += deltaStart;
    }
    const modifiers = [];
    for (let bit = 0; bit < tokenModifiers.length; bit += 1) {
      if ((modifierMask >>> bit) & 1) modifiers.push(tokenModifiers[bit]);
    }
    tokens.push({
      line,
      character,
      length,
      typeIndex,
      type: tokenTypes[typeIndex] !== undefined ? tokenTypes[typeIndex] : String(typeIndex),
      modifierMask,
      modifiers,
    });
  }
  return {
    kind: payload.kind,
    encoding: payload.encoding || 'utf-16',
    resultId: payload.resultId,
    legend: { tokenTypes, tokenModifiers },
    tokens,
  };
}

function splitLines(input) {
  const lines = input.split('\n');
  const starts = new Array(lines.length);
  let offset = 0;
  for (let index = 0; index < lines.length; index += 1) {
    starts[index] = offset;
    offset += lines[index].length + 1;
  }
  return { lines, starts };
}

function utf8Length(codePoint) {
  if (codePoint <= 0x7f) return 1;
  if (codePoint <= 0x7ff) return 2;
  if (codePoint <= 0xffff) return 3;
  return 4;
}

function coordinateToUtf16(lineText, units, encoding) {
  if (encoding === 'utf-16') return Math.max(0, Math.min(units, lineText.length));
  if (encoding !== 'utf-8' && encoding !== 'utf-32') {
    throw new TypeError(`unsupported encoding: ${encoding}`);
  }
  if (units <= 0) return 0;
  let consumed = 0;
  let utf16Units = 0;
  for (const character of lineText) {
    const width = encoding === 'utf-8' ? utf8Length(character.codePointAt(0)) : 1;
    if (consumed + width > units) break;
    consumed += width;
    utf16Units += character.length;
    if (consumed === units) break;
  }
  return utf16Units;
}

function toCodeMirrorRanges(value, options = {}) {
  const decoded = decodeSemanticTokens(value);
  if (typeof options.input !== 'string') {
    throw new TypeError('toCodeMirrorRanges requires options.input');
  }
  const input = options.input;
  const encoding = options.encoding || decoded.encoding || 'utf-16';
  const classPrefix = options.classPrefix !== undefined ? options.classPrefix : 'sl-';
  const { lines, starts } = splitLines(input);
  const ranges = [];
  for (const token of decoded.tokens) {
    const lineText = lines[token.line] !== undefined ? lines[token.line] : '';
    const lineStart = starts[token.line] !== undefined ? starts[token.line] : input.length;
    const startUnits = coordinateToUtf16(lineText, token.character, encoding);
    const endUnits = coordinateToUtf16(lineText, token.character + token.length, encoding);
    const from = lineStart + startUnits;
    const to = lineStart + endUnits;
    if (to <= from) continue;
    const classNames = [classPrefix + token.type];
    for (const modifier of token.modifiers) {
      classNames.push(classPrefix + 'mod-' + modifier);
    }
    ranges.push({
      from,
      to,
      length: to - from,
      type: token.type,
      role: token.type,
      typeIndex: token.typeIndex,
      modifierMask: token.modifierMask,
      modifiers: token.modifiers.slice(),
      classNames,
      className: classNames.join(' '),
      line: token.line,
      column: token.character,
    });
  }
  return ranges;
}

function toMonacoLegend(value) {
  const { tokenTypes, tokenModifiers } = normalizeSemanticPayload(value);
  return { tokenTypes, tokenModifiers };
}

function toMonacoSemanticTokens(value) {
  const { payload, data, tokenTypes, tokenModifiers } = normalizeSemanticPayload(value);
  const result = {
    legend: { tokenTypes, tokenModifiers },
    data: Uint32Array.from(data),
  };
  if (payload.resultId !== undefined) result.resultId = payload.resultId;
  return result;
}

function toMonacoEditorTokens(value) {
  return toMonacoSemanticTokens(value);
}

function parseFormatResult(value) {
  const payload = parsePayload(value, 'format result');
  if (!payload || !Array.isArray(payload.edits)) {
    throw new TypeError('format result requires an edits array');
  }
  return payload;
}

function editText(edit) {
  if (edit.newText !== undefined) return String(edit.newText);
  if (edit.new_text !== undefined) return String(edit.new_text);
  return '';
}

// Format edits use UTF-8 byte offsets (Rust string indices). Build a byte ->
// UTF-16 / line-column index over the input text for CodeMirror and Monaco.
function buildByteIndex(input) {
  const lines = [];
  let byteOffset = 0;
  let utf16Offset = 0;
  let lineStartByte = 0;
  let lineStartUtf16 = 0;
  let lineText = '';
  for (const character of input) {
    if (character === '\n') {
      lines.push({ byteStart: lineStartByte, utf16Start: lineStartUtf16, text: lineText });
      lineStartByte = byteOffset + 1;
      lineStartUtf16 = utf16Offset + 1;
      lineText = '';
    } else {
      lineText += character;
    }
    byteOffset += utf8Length(character.codePointAt(0));
    utf16Offset += character.length;
  }
  lines.push({ byteStart: lineStartByte, utf16Start: lineStartUtf16, text: lineText });
  return { lines, totalBytes: byteOffset, totalUtf16: utf16Offset };
}

function clampByteOffset(index, offset) {
  const value = Number(offset);
  if (!Number.isFinite(value)) throw new TypeError('format edit offsets must be numbers');
  return Math.max(0, Math.min(Math.trunc(value), index.totalBytes));
}

function byteOffsetToUtf16(index, offset) {
  const target = clampByteOffset(index, offset);
  let chosen = index.lines[0];
  for (const line of index.lines) {
    if (target >= line.byteStart) chosen = line;
    else break;
  }
  let remaining = target - chosen.byteStart;
  let utf16Units = 0;
  for (const character of chosen.text) {
    if (remaining <= 0) break;
    const width = utf8Length(character.codePointAt(0));
    if (width > remaining) break;
    remaining -= width;
    utf16Units += character.length;
  }
  return chosen.utf16Start + utf16Units;
}

function byteOffsetToPosition(index, offset) {
  const target = clampByteOffset(index, offset);
  let lineIndex = 0;
  for (let pointer = 0; pointer < index.lines.length; pointer += 1) {
    if (target >= index.lines[pointer].byteStart) lineIndex = pointer;
    else break;
  }
  const line = index.lines[lineIndex];
  const utf16 = byteOffsetToUtf16(index, target) - line.utf16Start;
  return { lineNumber: lineIndex + 1, column: utf16 + 1 };
}

function formatEditsToCodeMirror(value, input) {
  const payload = parseFormatResult(value);
  const index = typeof input === 'string' ? buildByteIndex(input) : null;
  const changes = payload.edits.map((edit) => {
    const start = Number(edit.start);
    const end = Number(edit.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      throw new TypeError('format edit requires numeric start and end');
    }
    return {
      from: index ? byteOffsetToUtf16(index, start) : start,
      to: index ? byteOffsetToUtf16(index, end) : end,
      insert: editText(edit),
    };
  });
  const result = { changes };
  if (payload.formatted !== undefined) result.formatted = payload.formatted;
  return result;
}

function formatEditsToMonaco(value, input) {
  const payload = parseFormatResult(value);
  if (typeof input !== 'string') {
    throw new TypeError('formatEditsToMonaco requires the input text');
  }
  const index = buildByteIndex(input);
  const edits = payload.edits.map((edit) => {
    const start = Number(edit.start);
    const end = Number(edit.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      throw new TypeError('format edit requires numeric start and end');
    }
    const startPosition = byteOffsetToPosition(index, start);
    const endPosition = byteOffsetToPosition(index, end);
    return {
      range: {
        startLineNumber: startPosition.lineNumber,
        startColumn: startPosition.column,
        endLineNumber: endPosition.lineNumber,
        endColumn: endPosition.column,
      },
      text: editText(edit),
    };
  });
  const result = { edits };
  if (payload.formatted !== undefined) result.formatted = payload.formatted;
  return result;
}

function decodeHtmlEntities(text) {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (match, entity) => {
    if (entity === 'amp') return '&';
    if (entity === 'lt') return '<';
    if (entity === 'gt') return '>';
    if (entity === 'quot') return '"';
    if (entity === 'apos') return "'";
    if (entity[0] === '#') {
      const hex = entity[1] === 'x' || entity[1] === 'X';
      const code = hex ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      if (Number.isFinite(code)) return String.fromCodePoint(code);
    }
    return match;
  });
}

// Converts renderHtml output (span.sl-* elements with HTML-escaped text) into
// offset-annotated segments usable as CodeMirror decoration ranges / preview
// markup. Offsets are UTF-16 code-unit offsets into the rendered text.
function htmlToTokenSegments(html) {
  if (typeof html !== 'string') throw new TypeError('htmlToTokenSegments expects an HTML string');
  const segments = [];
  const pattern = /<span(?:\s+class="([^"]*)")?\s*>([\s\S]*?)<\/span>/g;
  let offset = 0;
  let lastIndex = 0;
  let match;
  const pushPlain = (raw) => {
    if (!raw) return;
    const text = decodeHtmlEntities(raw);
    if (!text) return;
    segments.push({ from: offset, to: offset + text.length, text, classes: [], className: '' });
    offset += text.length;
  };
  while ((match = pattern.exec(html)) !== null) {
    if (match.index > lastIndex) pushPlain(html.slice(lastIndex, match.index));
    const classes = match[1] ? match[1].split(/\s+/).filter(Boolean) : [];
    const text = decodeHtmlEntities(match[2]);
    segments.push({ from: offset, to: offset + text.length, text, classes, className: classes.join(' ') });
    offset += text.length;
    lastIndex = pattern.lastIndex;
  }
  if (lastIndex < html.length) pushPlain(html.slice(lastIndex));
  return segments;
}

function renderHtmlToCodeMirrorRanges(html) {
  return htmlToTokenSegments(html);
}

function extractLanguageEntries(source) {
  if (!source) return [];
  if (Array.isArray(source)) return source;
  if (source.manifest && Array.isArray(source.manifest.entries)) return source.manifest.entries;
  if (Array.isArray(source.entries)) return source.entries;
  if (Array.isArray(source.languages)) {
    return source.languages.map((item) =>
      item && typeof item === 'object' ? { kind: 'language', ...item } : item
    );
  }
  return [];
}

function createLanguagePicker(source, options = {}) {
  const entries = extractLanguageEntries(source);
  const metadata = options.metadata || {};
  const extraAliases = options.aliases || {};
  const languages = entries
    .filter((entry) => entry && (entry.kind === undefined || entry.kind === 'language'))
    .map((entry) => {
      const meta = metadata[entry.id] || {};
      const aliases = [];
      const pushAlias = (value) => {
        if (typeof value === 'string' && value.length > 0 && !aliases.includes(value)) aliases.push(value);
      };
      if (Array.isArray(meta.aliases)) meta.aliases.forEach(pushAlias);
      if (Array.isArray(entry.aliases)) entry.aliases.forEach(pushAlias);
      for (const [alias, target] of Object.entries(extraAliases)) {
        if (typeof target === 'string' && target.toLowerCase() === String(entry.id).toLowerCase()) {
          pushAlias(alias);
        }
      }
      const title = meta.title || entry.title || entry.label || entry.id;
      return {
        id: entry.id,
        version: entry.version,
        label: title,
        title,
        aliases,
        embedded: Array.isArray(entry.embedded) ? entry.embedded.slice() : [],
      };
    })
    .filter((language) => typeof language.id === 'string' && language.id.length > 0)
    .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  const byIdMap = new Map(languages.map((language) => [language.id, language]));
  function resolve(token) {
    if (typeof token !== 'string' || token.trim().length === 0) return null;
    const trimmed = token.trim();
    const lower = trimmed.toLowerCase();
    const exact = languages.find((language) => language.id === trimmed);
    if (exact) return exact.id;
    const caseInsensitive = languages.find((language) => language.id.toLowerCase() === lower);
    if (caseInsensitive) return caseInsensitive.id;
    for (const language of languages) {
      if (language.aliases.some((alias) => String(alias).toLowerCase() === lower)) return language.id;
    }
    for (const [alias, target] of Object.entries(extraAliases)) {
      if (alias.toLowerCase() === lower && typeof target === 'string') {
        const match = languages.find(
          (language) => language.id === target || language.id.toLowerCase() === target.toLowerCase()
        );
        return match ? match.id : target;
      }
    }
    return null;
  }
  return {
    languages,
    options: languages.map((language) => ({ value: language.id, label: language.label })),
    resolve,
    byId(id) {
      return byIdMap.get(id) || null;
    },
    aliasesFor(id) {
      const language = byIdMap.get(id);
      return language ? language.aliases.slice() : [];
    },
  };
}

module.exports = {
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
};
