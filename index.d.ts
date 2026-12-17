export interface TokenRecord {
  offset: number;
  length: number;
  line: number;
  column: number;
  role: string;
  modifiers: string[];
  language?: string;
}
export class Token implements TokenRecord {
  constructor(raw: TokenRecord);
  offset: number;
  length: number;
  line: number;
  column: number;
  role: string;
  modifiers: string[];
  language?: string;
}
export class TokenStream {
  language: string;
  entry: string;
  diagnostics: unknown[];
  tokens: Token[];
  canonicalJson: string;
}
export interface EmbeddedLanguage {
  language: string;
  grammarJson: string;
  classificationJson: string;
}
export class Runtime {
  constructor(grammarJson: string, classificationJson: string, language?: string, embedded?: EmbeddedLanguage[]);
  tokenizeJson(input: string, entry?: string): string;
  semanticStreamJson(input: string, entry?: string): string;
  tokenize(input: string, entry?: string): TokenStream;
  renderHtml(input: string, themeJson: string, entry?: string): string;
  renderAnsi(input: string, themeJson: string, vocabularyJson: string, mode: string, entry?: string, profileJson?: string): string;
  presentJson(input: string, themeJson: string, vocabularyJson: string, profileJson?: string, entry?: string): string;
  renderLatex(input: string, themeJson: string, vocabularyJson: string, profileJson?: string, entry?: string): string;
  renderPdf(input: string, themeJson: string, vocabularyJson: string, profileJson?: string, entry?: string): Uint8Array;
  renderDocx(input: string, themeJson: string, vocabularyJson: string, profileJson?: string, entry?: string): Uint8Array;
  renderDocxXml(input: string, themeJson: string, vocabularyJson: string, profileJson?: string, entry?: string): string;
  semanticTokensJson(input: string, encoding?: 'utf-8' | 'utf-16' | 'utf-32', entry?: string): string;
  editorTokensJson(input: string, encoding?: 'utf-8' | 'utf-16' | 'utf-32', entry?: string): string;
  formatJson(input: string, modelJson?: string, mode?: 'full' | 'range' | 'on-type', start?: number, end?: number, offset?: number, typed?: string, entry?: string): string;
  static renderCss(themeJson: string, vocabularyJson: string, profileJson?: string): string;
}
