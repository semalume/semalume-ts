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
export class StreamDiagnostic {
  readonly code: string;
  readonly severity: string;
  readonly message: string;
  readonly rule?: string;
  readonly offset?: number;
  readonly endOffset?: number;
  readonly line?: number;
  readonly column?: number;
  readonly endLine?: number;
  readonly endColumn?: number;
  readonly isError: boolean;
  readonly isWarning: boolean;
  toString(): string;
}
export class TokenStream {
  language: string;
  entry: string;
  diagnostics: StreamDiagnostic[];
  tokens: Token[];
  canonicalJson: string;
  reconstructs(input: string): boolean;
  errors(): StreamDiagnostic[];
}
export class SourceIdentity {
  encoding: string;
  byteLength: number;
  sha256: string;
}
export class Provenance {
  grammarChecksum: string;
  grammarSourceHash: string;
  semanticsChecksum: string;
  semanticsSourceHash: string;
  vocabularyVersion: string;
  engineName: string;
  engineVersion: string;
}
export class SemanticStream {
  kind: string;
  schemaVersion: string;
  language: string;
  entry: string;
  source: SourceIdentity;
  provenance: Provenance;
  tokens: Token[];
  diagnostics: StreamDiagnostic[];
  id: string;
  reconstructs(input: string): boolean;
  errors(): StreamDiagnostic[];
}
export class TokenLegend {
  tokenTypes: string[];
  tokenModifiers: string[];
  typeName(index: number): string | undefined;
  modifierNames(mask: number): string[];
}
export class SemanticTokens {
  kind: string;
  encoding: string;
  resultId: string;
  legend: TokenLegend;
  data: number[];
}
export class EditorTokens {
  kind: string;
  schemaVersion: string;
  encoding: string;
  resultId: string;
  legend: TokenLegend;
  data: number[];
}
export class FormatEdit {
  start: number;
  end: number;
  newText: string;
}
export class FormatResult {
  kind: string;
  schemaVersion: string;
  language: string;
  mode: string;
  edits: FormatEdit[];
  formatted: string;
  readonly changed: boolean;
}
export class PresentationStyle {
  foreground?: string;
  background?: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  overline: boolean;
  strikethrough: boolean;
  superscript: boolean;
  subscript: boolean;
  highlight?: string;
  fontFamily?: string;
  fontStyle?: string;
  fontWeight?: string;
  fontWidth?: string;
}
export class ThemeRef {
  id: string;
  version: string;
  checksum: string;
}
export class ProfileRef {
  id: string;
  checksum: string;
}
export class PresentationSpan {
  offset: number;
  length: number;
  text: string;
  role: string;
  modifiers: string[];
  language?: string;
  style: PresentationStyle;
}
export class Presentation {
  kind: string;
  schemaVersion: string;
  medium: string;
  vocabularyVersion: string;
  theme: ThemeRef;
  profile: ProfileRef | null;
  media: string[];
  spans: PresentationSpan[];
}
export class CstNode {
  id: number;
  kind: string;
  field?: string;
  path?: string;
  start: number;
  end: number;
  role?: string;
  modifiers: string[];
  language?: string;
  recovery: boolean;
  trivia: boolean;
  children: number[];
  readonly leaf: boolean;
}
export class Cst {
  kind: string;
  schemaVersion: string;
  textHash: string;
  complete: boolean;
  root: number;
  nodes: CstNode[];
  readonly rootNode: CstNode | undefined;
  node(index: number): CstNode | undefined;
  nodeById(id: number): CstNode | undefined;
  childrenOf(index: number | CstNode): CstNode[];
  text(input: string, index: number | CstNode): string;
}
export interface EmbeddedLanguage {
  language: string;
  grammarJson: string;
  classificationJson: string;
  compiledPlanJson?: string;
}
export interface ExplainToken {
  offset: number;
  length: number;
  role: string;
  modifiers: string[];
  language?: string;
}
export interface ExplainResult {
  kind: 'semalume.explain';
  schema_version: string;
  language: string;
  offset: number;
  text?: string;
  capture?: string;
  path?: unknown;
  binding?: Record<string, unknown> | null;
  defaulted?: boolean;
  token: ExplainToken | null;
  style?: Record<string, unknown>;
}
export class Runtime {
  constructor(grammarJson: string, classificationJson: string, language?: string, embedded?: EmbeddedLanguage[], compiledPlanJson?: string);
  /** Language id the runtime tokenizes with (derived from classification when omitted). */
  readonly language: string;
  tokenizeJson(input: string, entry?: string): string;
  semanticStreamJson(input: string, entry?: string): string;
  tokenize(input: string, entry?: string): TokenStream;
  semanticStream(input: string, entry?: string): SemanticStream;
  renderHtml(input: string, themeJson: string, entry?: string): string;
  renderAnsi(input: string, themeJson: string, vocabularyJson: string, mode: string, entry?: string, profileJson?: string): string;
  presentJson(input: string, themeJson: string, vocabularyJson: string, profileJson?: string, entry?: string): string;
  present(input: string, themeJson: string, vocabularyJson: string, profileJson?: string, entry?: string): Presentation;
  renderLatex(input: string, themeJson: string, vocabularyJson: string, profileJson?: string, entry?: string): string;
  renderPdf(input: string, themeJson: string, vocabularyJson: string, profileJson?: string, entry?: string): Uint8Array;
  renderDocx(input: string, themeJson: string, vocabularyJson: string, profileJson?: string, entry?: string): Uint8Array;
  renderDocxXml(input: string, themeJson: string, vocabularyJson: string, profileJson?: string, entry?: string): string;
  semanticTokensJson(input: string, encoding?: 'utf-8' | 'utf-16' | 'utf-32', entry?: string): string;
  semanticTokens(input: string, encoding?: 'utf-8' | 'utf-16' | 'utf-32', entry?: string): SemanticTokens;
  editorTokensJson(input: string, encoding?: 'utf-8' | 'utf-16' | 'utf-32', entry?: string): string;
  editorTokens(input: string, encoding?: 'utf-8' | 'utf-16' | 'utf-32', entry?: string): EditorTokens;
  formatJson(input: string, modelJson?: string, mode?: 'full' | 'range' | 'on-type', start?: number, end?: number, offset?: number, typed?: string, entry?: string): string;
  format(input: string, modelJson?: string, mode?: 'full' | 'range' | 'on-type', start?: number, end?: number, offset?: number, typed?: string, entry?: string): FormatResult;
  cstJson(input: string, entry?: string): string;
  cst(input: string, entry?: string): Cst;
  explainJson(input: string, offset: number, themeJson?: string, vocabularyJson?: string, profileJson?: string, entry?: string): string;
  explain(input: string, offset: number, themeJson?: string, vocabularyJson?: string, profileJson?: string, entry?: string): ExplainResult;
  static renderCss(themeJson: string, vocabularyJson: string, profileJson?: string): string;
}

export const RUNTIME_VERSION: string;

// Canonical JSON and SHA-256 helpers
/** Browser/Worker entry: fetch and initialize the pkg-web wasm build (idempotent). */
export function init(options?: unknown): Promise<typeof import("./index")>;

export function canonicalJson(value: unknown): string;
export function canonicalString(value: string): string;
export function bytesToText(value: string | Uint8Array | ArrayBuffer): string;
export function utf8Bytes(text: string): Uint8Array;
export function toBytes(value: string | Uint8Array | ArrayBuffer): Uint8Array;
export function sha256Hex(value: string | Uint8Array | ArrayBuffer): Promise<string>;
export function sha256Prefixed(value: string | Uint8Array | ArrayBuffer): Promise<string>;
export function isSha256(value: string): boolean;
export function isNodeRuntime(): boolean;

// Errors
export interface SemalumeErrorOptions {
  code?: string;
  details?: unknown;
  cause?: unknown;
}
export class SemalumeError extends Error {
  code?: string;
  details?: unknown;
  cause?: unknown;
  constructor(message: string, options?: SemalumeErrorOptions);
}
export class MissingArtifactError extends SemalumeError {}
export class ChecksumError extends SemalumeError {}
export class CompatibilityError extends SemalumeError {}
export class ValidationError extends SemalumeError {}
export class SchemaError extends SemalumeError {}
export class NotFoundError extends SemalumeError {}
export class GrammarError extends SemalumeError {}
export class InputError extends SemalumeError {}
export class IoError extends SemalumeError {}

// Cache storage
export interface BundleStorage {
  get(key: string): Promise<string | null> | string | null;
  set(key: string, value: string): Promise<void> | void;
  delete(key: string): Promise<void> | void;
  keys(): Promise<string[]> | string[];
}
export class MemoryStorage implements BundleStorage {
  constructor(initial?: Record<string, string>);
  snapshot(): Record<string, string>;
}
export class FileStorage implements BundleStorage {
  constructor(root: string);
}
export class IndexedDBStorage implements BundleStorage {
  constructor(options?: { dbName?: string; storeName?: string });
}
export class CacheStorageStorage implements BundleStorage {
  constructor(cacheName?: string);
}
export class LocalStorageStorage implements BundleStorage {
  constructor(storage?: unknown);
}
export function createBrowserStorage(options?: { dbName?: string; storeName?: string; cacheName?: string }): BundleStorage;
export function createDefaultStorage(options?: { dbName?: string; storeName?: string; cacheName?: string }): BundleStorage;
export function bundleNamespace(bundleVersion: string, checksum: string): string;
export class VersionedCache {
  constructor(storage: BundleStorage, identity: { bundle_version: string; checksum: string }, options?: { scope?: string });
  namespace: string;
  scope: string | null;
  activeKey: string;
  prepare(): Promise<{ invalidated: string[]; previousNamespace: string | null; namespace: string }>;
  get(subkey: string): Promise<string | null>;
  set(subkey: string, value: string): Promise<void>;
  delete(subkey: string): Promise<void>;
  keys(): Promise<string[]>;
}

// Bundle loader
export interface ArtifactRef {
  kind: 'language' | 'theme' | 'formatting';
  id: string;
  version: string;
  schema_version?: string;
  checksum: string;
  grammar_checksum?: string;
  source_hash?: string;
  embedded?: string[];
  files?: Record<string, string>;
  file_sha256?: Record<string, string>;
  urls?: Record<string, string>;
  provenance?: Record<string, unknown>;
  license?: string | string[];
}
export interface BundleManifest {
  kind: 'semalume.bundle';
  schema_version: string;
  bundle_version: string;
  vocabulary_version: string;
  runtime_compat: { min: string; max?: string };
  vocabulary: { path: string; sha256: string };
  entries: ArtifactRef[];
  checksum: string;
}
export interface PreloadedBundle {
  manifest: BundleManifest | string;
  files?: Record<string, string | Uint8Array> | ((relativePath: string) => Promise<unknown> | unknown) | Map<string, string | Uint8Array>;
  url?: string;
  manifestUrl?: string;
}
export interface BundleLoadOptions {
  runtimeVersion?: string;
  storage?: BundleStorage;
  fetch?: (url: string) => Promise<unknown>;
  offline?: boolean;
  baseUrl?: string;
  aliases?: Record<string, string>;
  supportedSchemaMajors?: number[];
  files?: unknown;
  manifestUrl?: string;
  cacheScope?: string;
}
export interface LoadedVocabulary {
  parsed: Record<string, unknown>;
  text: string;
  source: string;
  sha256: string;
  version: string;
}
export interface BundleLanguageHandle {
  id: string;
  language: string;
  version: string;
  entry: ArtifactRef;
  package: Record<string, unknown>;
  grammar: Record<string, unknown>;
  semantics: Record<string, unknown>;
  texts: { package: string; grammar: string; semantics: string; compiled?: string };
  embedded: string[];
  embeddedEntries: EmbeddedLanguage[];
  runtime: Runtime;
  vocabulary: LoadedVocabulary | null;
  checksums: { semantics: string; grammar: string; source_hash: string };
  tokenize(input: string, entry?: string): TokenStream;
  tokenizeJson(input: string, entry?: string): string;
  semanticTokensJson(input: string, encoding?: string, entry?: string): string;
  editorTokensJson(input: string, encoding?: string, entry?: string): string;
  formatJson(input: string, modelJson?: string, mode?: string, start?: number, end?: number, offset?: number, typed?: string, entry?: string): string;
  renderHtml(input: string, themeJson: string, entry?: string): string;
}
export interface DescribedLanguage {
  id: string;
  version: string;
  title: string;
  aliases: string[];
  embedded: string[];
  checksum: string;
  grammar_checksum: string;
  source_hash: string;
}
export interface LoadedThemeHandle {
  kind: 'theme';
  id: string;
  version: string;
  entry: ArtifactRef;
  text: string;
  parsed: Record<string, unknown>;
  checksum: string;
  source: string;
}
export interface LoadedFormattingHandle {
  kind: 'formatting';
  id: string;
  version: string;
  entry: ArtifactRef;
  text: string;
  parsed: Record<string, unknown>;
  checksum: string;
  source: string;
}
export interface VersionedLoadOptions {
  version?: string;
}
export class ArtifactLoader {
  manifest: unknown;
  runtimeVersion: string;
  cacheScope: string | null;
  sourceKind: string;
  readonly sourceLabel: string;
  readonly bundleVersion: string;
  readonly checksum: string;
  readonly storage: BundleStorage | null;
  resolveLanguageId(token: string): Promise<string>;
  resolveLanguage(token: string): Promise<string>;
  resolveId(kind: 'language' | 'theme' | 'formatting', token: string): Promise<string>;
  loadVocabulary(): Promise<LoadedVocabulary>;
  loadLanguage(token: string, options?: VersionedLoadOptions): Promise<BundleLanguageHandle>;
  loadTheme(token: string, options?: VersionedLoadOptions): Promise<LoadedThemeHandle>;
  loadFormatting(token: string, options?: VersionedLoadOptions): Promise<LoadedFormattingHandle>;
  describeLanguages(): Promise<DescribedLanguage[]>;
  entries(): ArtifactRef[];
}
export class BundleLoader extends ArtifactLoader {
  manifest: BundleManifest;
  constructor(options?: Record<string, unknown>);
  static fromUrl(manifestUrl: string, options?: BundleLoadOptions): Promise<BundleLoader>;
  static fromPreloaded(preloaded: PreloadedBundle, options?: BundleLoadOptions): Promise<BundleLoader>;
  static fromDirectory(directory: string, options?: BundleLoadOptions): Promise<BundleLoader>;
  static fromPath(manifestPath: string, options?: BundleLoadOptions): Promise<BundleLoader>;
}
export interface RegistryIndex {
  kind: 'semalume.registry';
  schema_version: string;
  registry_version: string;
  vocabulary_version: string;
  bundles: Array<Record<string, unknown>>;
  artifacts: ArtifactRef[];
  vocabulary: { version: string; url: string; sha256: string };
  licenses?: Record<string, number>;
  provenance?: Array<Record<string, unknown>>;
  signature?: Record<string, unknown>;
  mirrors?: string[];
}
export interface RegistryLoadOptions extends BundleLoadOptions {
  mirrors?: string[];
  indexUrl?: string;
}
export interface RegistryManifest {
  kind: 'semalume.registry';
  schema_version: string;
  bundle_version: string;
  vocabulary_version: string;
  vocabulary: { path: string; sha256: string };
  entries: ArtifactRef[];
  checksum: string;
}
export class RegistryLoader extends ArtifactLoader {
  manifest: RegistryManifest;
  mirrors: string[];
  static fromUrl(indexUrl: string, options?: RegistryLoadOptions): Promise<RegistryLoader>;
  static fromPreloaded(preloaded: RegistryIndex | { registry: RegistryIndex } | string | Uint8Array, options?: RegistryLoadOptions): Promise<RegistryLoader>;
}
export function mirrorIndexUrl(mirror: string): string;

export type RegisterSource =
  | { kind: 'bundle'; manifest: string; base_url?: string }
  | { kind: 'registry'; index: string; mirrors?: string[] };
export interface RegisterBindingObject {
  id?: string;
  version?: string;
  source?: string | RegisterSource;
}
export type RegisterBinding = string | RegisterBindingObject;
export interface RegisterDocument {
  kind: 'semalume.register';
  schema_version: string;
  id?: string;
  title?: string;
  description?: string;
  checksum?: string;
  default_source?: string;
  sources?: Record<string, RegisterSource>;
  grammars?: Record<string, RegisterBinding>;
  themes?: Record<string, RegisterBinding>;
  formatting?: Record<string, RegisterBinding>;
}
export interface RegisterLoadOptions {
  runtimeVersion?: string;
  storage?: BundleStorage;
  fetch?: (url: string) => Promise<unknown>;
  offline?: boolean;
  baseUrl?: string;
  supportedSchemaMajors?: number[];
  location?: string;
}
export interface RegisterDescription {
  id: string | null;
  title: string | null;
  description: string | null;
  location: string | null;
  default_source: string | null;
  sources: Array<{ name: string; kind: 'bundle' | 'registry' }>;
  grammars: Record<string, { id: string; version: string | null; source: string }>;
  themes: Record<string, { id: string; version: string | null; source: string }>;
  formatting: Record<string, { id: string; version: string | null; source: string }>;
}
export class RegisterLoader {
  constructor(register: RegisterDocument, options?: RegisterLoadOptions);
  static fromUrl(location: string, options?: RegisterLoadOptions): Promise<RegisterLoader>;
  static fromPath(filePath: string, options?: RegisterLoadOptions): Promise<RegisterLoader>;
  static fromPreloaded(
    preloaded: RegisterDocument | { register: RegisterDocument } | string | Uint8Array,
    options?: RegisterLoadOptions
  ): Promise<RegisterLoader>;
  register: RegisterDocument;
  locationUrl: string | null;
  has(kind: 'grammar' | 'language' | 'theme' | 'formatting', key: string): boolean;
  loadGrammar(key: string): Promise<BundleLanguageHandle>;
  loadLanguage(key: string): Promise<BundleLanguageHandle>;
  loadTheme(key: string): Promise<LoadedThemeHandle>;
  loadFormatting(key: string): Promise<LoadedFormattingHandle>;
  describe(): RegisterDescription;
}
export function validateRegister(value: unknown, options?: { supportedSchemaMajors?: number[] }): RegisterDocument;
export const REGISTER_KIND: string;

export function parseVersionString(version: string, label?: string): { major: number; minor: number; patch: number; raw: string };
export function compareVersions(left: string, right: string): number;
export function parseVersionConstraint(
  constraint: string,
  label?: string
): { raw: string; matches(version: { major: number; minor: number; patch: number }): boolean };
export function checkSchemaVersion(label: string, schemaVersion: string, supportedMajors?: number[]): void;
export function checkRuntimeCompat(manifest: BundleManifest, runtimeVersion: string): void;
export const SUPPORTED_SCHEMA_MAJORS: number[];
export function defaultFetch(url: string): Promise<unknown>;

// Worker handler and main-thread client
export interface WorkerInitConfig {
  language?: string;
  grammarKey?: string;
  grammarJson?: string;
  grammar?: string;
  classificationJson?: string;
  semanticsJson?: string;
  semantics?: string;
  embedded?: Array<{ language: string; grammarJson: string; classificationJson: string }> | Array<Record<string, string>>;
  bundle?: PreloadedBundle | BundleLoader;
  register?: RegisterLoader | RegisterDocument | string;
  registerUrl?: string;
  registerDocument?: RegisterDocument | string;
  baseUrl?: string;
  runtimeVersion?: string;
  fetch?: (url: string) => Promise<unknown>;
  offline?: boolean;
  storage?: BundleStorage;
  aliases?: Record<string, string>;
}
export interface WorkerRequest {
  id?: number | string;
  op?: string;
  type?: string;
  [key: string]: unknown;
}
export interface WorkerReply<T = unknown> {
  id?: number | string;
  ok: boolean;
  result?: T;
  error?: { name: string; message: string; code?: string; details?: unknown };
}
export interface WorkerHandler {
  handle(message: WorkerRequest): Promise<WorkerReply>;
  handleMessage(message: WorkerRequest): Promise<WorkerReply>;
  info(): Record<string, unknown>;
  readonly language: string | null;
  readonly initialized: boolean;
  readonly handleResult: BundleLanguageHandle | null;
}
export function createWorkerHandler(options?: { RuntimeFactory?: () => typeof Runtime; Runtime?: typeof Runtime; runtimeVersion?: string }): WorkerHandler;
export function handleRequest(handler: WorkerHandler, request: WorkerRequest): Promise<WorkerReply>;
export function installWorkerScope(scope: { onmessage: unknown; postMessage(message: unknown): void }, handler?: WorkerHandler): WorkerHandler;
export function createHandlerTransport(handler: WorkerHandler): {
  postMessage(message: unknown): void;
  addEventListener(type: string, listener: (event: { data: WorkerReply }) => void): void;
  removeEventListener(type: string, listener: (event: { data: WorkerReply }) => void): void;
};
export interface LiveTokenizer {
  update(input: string, requestOptions?: Record<string, unknown>): void;
  flush(): Promise<unknown>;
  cancel(): void;
  dispose(): void;
  readonly pending: boolean;
}
export class WorkerClient {
  constructor(worker: unknown, options?: { handler?: WorkerHandler });
  static fromHandler(handler: WorkerHandler, options?: Record<string, unknown>): WorkerClient;
  request(message: WorkerRequest): Promise<unknown>;
  init(config: WorkerInitConfig): Promise<Record<string, unknown>>;
  tokenize(input: string, options?: Record<string, unknown>): Promise<Record<string, unknown>>;
  diagnostics(input: string, options?: Record<string, unknown>): Promise<Array<Record<string, unknown>>>;
  semanticTokens(input: string, options?: Record<string, unknown>): Promise<Record<string, unknown>>;
  editorTokens(input: string, options?: Record<string, unknown>): Promise<Record<string, unknown>>;
  format(input: string, options?: Record<string, unknown>): Promise<Record<string, unknown>>;
  setLanguage(language: string): Promise<Record<string, unknown>>;
  info(): Promise<Record<string, unknown>>;
  ping(): Promise<{ pong: boolean }>;
  createLiveTokenizer(options?: Record<string, unknown>): LiveTokenizer;
  dispose(): void;
}
export function createLiveTokenizer(client: WorkerClient, options?: {
  waitMs?: number;
  onTokens?: (result: unknown, job: { input: string; options?: Record<string, unknown>; sequence: number }) => void;
  onError?: (error: unknown, job: { input: string; options?: Record<string, unknown>; sequence: number }) => void;
}): LiveTokenizer;
export function debounce<T extends (...args: any[]) => any>(fn: T, waitMs?: number): T & { cancel(): void; flush(): ReturnType<T> | undefined };

// Editor adapters
export interface DecodedSemanticToken {
  line: number;
  character: number;
  length: number;
  typeIndex: number;
  type: string;
  modifierMask: number;
  modifiers: string[];
}
export interface DecodedSemanticTokens {
  kind?: string;
  encoding: string;
  resultId?: string;
  legend: { tokenTypes: string[]; tokenModifiers: string[] };
  tokens: DecodedSemanticToken[];
}
export interface CodeMirrorRange {
  from: number;
  to: number;
  length: number;
  type: string;
  role: string;
  typeIndex: number;
  modifierMask: number;
  modifiers: string[];
  classNames: string[];
  className: string;
  line: number;
  column: number;
}
export interface MonacoSemanticTokens {
  legend: { tokenTypes: string[]; tokenModifiers: string[] };
  data: Uint32Array;
  resultId?: string;
}
export interface MonacoTextEdit {
  range: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number };
  text: string;
}
export interface HtmlTokenSegment {
  from: number;
  to: number;
  text: string;
  classes: string[];
  className: string;
}
export interface LanguagePickerEntry {
  id: string;
  version?: string;
  label: string;
  title: string;
  aliases: string[];
  embedded: string[];
}
export interface LanguagePicker {
  languages: LanguagePickerEntry[];
  options: Array<{ value: string; label: string }>;
  resolve(token: string): string | null;
  byId(id: string): LanguagePickerEntry | null;
  aliasesFor(id: string): string[];
}
export function decodeSemanticTokens(payload: object | string): DecodedSemanticTokens;
export function toCodeMirrorRanges(payload: object | string, options: { input: string; encoding?: 'utf-8' | 'utf-16' | 'utf-32'; classPrefix?: string }): CodeMirrorRange[];
export function toMonacoLegend(payload: object | string): { tokenTypes: string[]; tokenModifiers: string[] };
export function toMonacoSemanticTokens(payload: object | string): MonacoSemanticTokens;
export function toMonacoEditorTokens(payload: object | string): MonacoSemanticTokens;
export function formatEditsToCodeMirror(payload: object | string, input?: string): { changes: Array<{ from: number; to: number; insert: string }>; formatted?: string };
export function formatEditsToMonaco(payload: object | string, input: string): { edits: MonacoTextEdit[]; formatted?: string };
export function htmlToTokenSegments(html: string): HtmlTokenSegment[];
export function renderHtmlToCodeMirrorRanges(html: string): HtmlTokenSegment[];
export function createLanguagePicker(
  source: BundleManifest | BundleLoader | ArtifactRef[] | { entries?: ArtifactRef[]; languages?: Array<Record<string, unknown>>; manifest?: { entries: ArtifactRef[] } },
  options?: { metadata?: Record<string, { title?: string; aliases?: string[] }>; aliases?: Record<string, string> }
): LanguagePicker;

// Highlighter core and Shiki-style adapters
export interface ThemedToken {
  content: string;
  /** Global UTF-16 code-unit offset in the input code. */
  offset: number;
  color?: string;
  bgColor?: string;
  /** Shiki font style bitmask: 1 italic, 2 bold, 4 underline, 8 strikethrough. */
  fontStyle: number;
  htmlStyle: Record<string, string>;
  role: string;
  modifiers: string[];
  language?: string;
  classes: string[];
  className: string;
}
export interface CodeToTokensResult {
  lang: string;
  language: string;
  plaintext: boolean;
  tokens: ThemedToken[][];
  flatTokens: ThemedToken[];
  fg?: string;
  bg?: string;
  themeName?: string;
  themeId?: string;
  themeClassName?: string;
  rootStyle: string;
  theme: Record<string, unknown> | null;
  themes?: Record<string, Record<string, unknown>>;
  diagnostics?: Array<{ code: string; severity: string; message: string }>;
}
export interface HASTElement {
  type: 'element';
  tagName: string;
  properties: Record<string, unknown>;
  children: HASTNode[];
  data?: Record<string, unknown>;
}
export interface HASTText {
  type: 'text';
  value: string;
}
export interface HASTRoot {
  type: 'root';
  children: HASTNode[];
}
export type HASTNode = HASTElement | HASTText;
export interface ShikiTransformerContext {
  meta?: Record<string, unknown>;
  options: HighlightOptions;
  readonly source?: string;
  readonly tokens?: ThemedToken[][];
  readonly root?: HASTRoot | null;
  readonly pre?: HASTElement | null;
  readonly code?: HASTElement | null;
  readonly lines?: HASTElement[];
  readonly structure?: string;
  addClassToHast(node: HASTElement, className: string | string[]): HASTElement;
  codeToHast(code: string, options?: HighlightOptions): HASTRoot;
  codeToTokens(code: string, options?: HighlightOptions): CodeToTokensResult;
}
export interface ShikiTransformer {
  name?: string;
  enforce?: 'pre' | 'post';
  preprocess?(this: ShikiTransformerContext, code: string, options: HighlightOptions): string | void;
  tokens?(this: ShikiTransformerContext, tokens: ThemedToken[][], options?: HighlightOptions): ThemedToken[][] | void;
  span?(this: ShikiTransformerContext, hast: HASTElement, line: number, col: number, lineElement: HASTElement, token: ThemedToken): HASTElement | void;
  line?(this: ShikiTransformerContext, hast: HASTElement, line: number): HASTElement | void;
  code?(this: ShikiTransformerContext, hast: HASTElement): HASTElement | void;
  pre?(this: ShikiTransformerContext, hast: HASTElement): HASTElement | void;
  root?(this: ShikiTransformerContext, hast: HASTRoot): HASTRoot | void;
  postprocess?(this: ShikiTransformerContext, html: string, options: HighlightOptions): string | void;
}
export interface LanguageSpec {
  grammarJson: string;
  classificationJson: string;
  language?: string;
  aliases?: string[];
  embedded?: Array<Record<string, unknown>>;
  compiledPlanJson?: string;
}
export interface ThemeBridge {
  (input: unknown, context: { name?: string; highlighter: SemalumeHighlighter }): unknown;
}
export interface ThemeBridgeObject {
  importTheme(input: unknown, context: { name?: string; highlighter: SemalumeHighlighter }): unknown;
  convertTheme?(input: unknown, context: { name?: string; highlighter: SemalumeHighlighter }): unknown;
}
export interface HighlightOptions {
  lang?: string;
  language?: string;
  theme?: string | Record<string, unknown> | null | false;
  themes?: Record<string, string | Record<string, unknown>>;
  defaultColor?: string | false;
  colorsRendering?: 'css-vars' | 'none';
  cssVariablePrefix?: string;
  transformers?: ShikiTransformer | ShikiTransformer[];
  meta?: Record<string, unknown>;
  vocabulary?: string | Record<string, unknown>;
  profile?: string | Record<string, unknown>;
  entry?: string;
  rootStyle?: false | string;
  tabindex?: string | number | false | null;
  codeClass?: string;
  includeClasses?: boolean;
  highlighter?: SemalumeHighlighter;
  [key: string]: unknown;
}
export interface HighlighterOptions {
  runtime?: Runtime;
  runtimes?: Record<string, Runtime | Record<string, unknown> | LanguageSpec>;
  languages?: Record<string, Runtime | Record<string, unknown> | LanguageSpec>;
  grammarJson?: string;
  classificationJson?: string;
  language?: string;
  lang?: string;
  loader?: unknown;
  theme?: string | Record<string, unknown>;
  themes?: Array<string | Record<string, unknown>> | Record<string, string | Record<string, unknown>>;
  vocabulary?: string | Record<string, unknown>;
  profile?: string | Record<string, unknown>;
  aliases?: Record<string, string>;
  themeBridge?: ThemeBridge | ThemeBridgeObject;
  langs?: string | Array<string | Record<string, unknown>> | Record<string, unknown>;
  defaultLanguage?: string;
}
export class SemalumeHighlighter {
  constructor(options?: HighlighterOptions);
  registerLanguage(target: string, source: Runtime | Record<string, unknown> | LanguageSpec, options?: { aliases?: string[] }): { id: string; language: string; runtime: Runtime; aliases: string[] };
  resolveLanguage(token: string): { id: string; language: string; plaintext: boolean; runtime: Runtime | null; entry: unknown } | null;
  hasLanguage(token: string): boolean;
  getLoadedLanguages(): string[];
  loadLanguage(input: string | string[] | Record<string, unknown>): Promise<string | null | SemalumeHighlighter>;
  registerTheme(name: string, source: string | Record<string, unknown>): Record<string, unknown>;
  loadTheme(input: string | string[] | Record<string, unknown>): Promise<Record<string, unknown> | null>;
  setTheme(name: string): Record<string, unknown>;
  getTheme(name?: string): Record<string, unknown> | null;
  getLoadedThemes(): string[];
  codeToTokensSync(code: string, options?: HighlightOptions): CodeToTokensResult;
  codeToTokens(code: string, options?: HighlightOptions): Promise<CodeToTokensResult>;
  codeToTokensBase(code: string, options?: HighlightOptions): Promise<ThemedToken[][]>;
  codeToHtmlSync(code: string, options?: HighlightOptions): string;
  codeToHtml(code: string, options?: HighlightOptions): Promise<string>;
  themeCss(themeOption?: string | Record<string, unknown>, options?: { vocabulary?: string | Record<string, unknown>; profile?: string | Record<string, unknown> }): string;
  dispose(): void;
}
export function createHighlighter(options?: HighlighterOptions): Promise<SemalumeHighlighter>;
export function getHighlighter(options?: HighlighterOptions): Promise<SemalumeHighlighter>;
export function createHighlighterCore(options?: HighlighterOptions): Promise<SemalumeHighlighter>;
export function codeToHtml(code: string, options?: HighlightOptions & HighlighterOptions): Promise<string>;
export function codeToHtmlSync(code: string, options?: HighlightOptions & HighlighterOptions): string;
export function codeToTokens(code: string, options?: HighlightOptions & HighlighterOptions): Promise<CodeToTokensResult>;
export function codeToTokensSync(code: string, options?: HighlightOptions & HighlighterOptions): CodeToTokensResult;
export function codeToTokensBase(code: string, options?: HighlightOptions & HighlighterOptions): Promise<ThemedToken[][]>;
export function renderTokensHtml(result: CodeToTokensResult, options?: HighlightOptions): string;
export function flattenTokenLines(lines: ThemedToken[][]): ThemedToken[];
export function flattenTokens(lines: ThemedToken[][]): ThemedToken[];

// Markdown / docs pipeline adapters
export interface MarkdownLike {
  options: Record<string, unknown> & { highlight?: (code: string, lang: string, attrs?: string) => unknown };
  semalume?: { highlighter: SemalumeHighlighter; highlight: (code: string, lang?: string, attrs?: string) => string | undefined };
  use(...args: unknown[]): unknown;
}
export interface PluginOptions extends HighlighterOptions {
  highlighter?: SemalumeHighlighter;
  defaultLanguage?: string;
  onError?: (error: unknown, context: unknown) => unknown;
  onUnknown?: 'ignore' | 'throw';
  rootStyle?: false | string;
  tabindex?: string | number | false | null;
  includeClasses?: boolean;
  skipHighlighted?: boolean;
  mode?: 'remark' | 'rehype' | 'both';
}
export function markdownItPlugin(md: MarkdownLike, options?: PluginOptions): MarkdownLike;
export function markdownItSemalume(md: MarkdownLike, options?: PluginOptions): MarkdownLike;
export function remarkSemalume(options?: PluginOptions): (tree: unknown, file?: unknown) => unknown;
export function rehypeSemalume(options?: PluginOptions): (tree: unknown, file?: unknown) => unknown;
export interface AstroIntegration {
  name: string;
  hooks: {
    'astro:config:setup': (context: { updateConfig: (config: Record<string, unknown>) => void }) => Promise<Record<string, unknown>>;
  };
}
export function astroSemalume(options?: PluginOptions): AstroIntegration;
export function resultToHast(result: CodeToTokensResult, options?: { codeClass?: string; rootStyle?: false | string; tabindex?: string | number | false | null; includeClasses?: boolean }): Record<string, unknown>;
export function tokensToHast(result: CodeToTokensResult, options?: { codeClass?: string; rootStyle?: false | string; tabindex?: string | number | false | null; includeClasses?: boolean }): Record<string, unknown>;

// Prism adapter
export interface PrismLike {
  highlight(code: string, grammar: unknown, language?: string): string;
  languages: Record<string, unknown>;
}
export interface PrismPluginHandle {
  Prism: PrismLike;
  highlighter: SemalumeHighlighter;
  highlight(code: string, language: string): string;
  uninstall(): void;
}
export function prismPlugin(Prism: PrismLike, options?: PluginOptions & { languages?: string[] }): PrismPluginHandle;
export function installPrism(Prism: PrismLike, options?: PluginOptions & { languages?: string[] }): PrismPluginHandle;
export function prismHighlight(code: string, language: string, options?: HighlightOptions & HighlighterOptions): string;
export function prismTokenForRole(role: string): string | null;

// Streaming / incremental fence tokenization and cancellation
export interface CancellationSource {
  cancelled: boolean;
  onCancel(listener: (reason?: unknown) => void): () => void;
  cancel(reason?: unknown): boolean;
}
export class CancellationToken implements CancellationSource {
  constructor();
  readonly cancelled: boolean;
  readonly isCancelled: boolean;
  readonly reason: unknown;
  cancel(reason?: unknown): boolean;
  onCancel(listener: (reason?: unknown) => void): () => void;
  throwIfCancelled(): void;
  static from(source?: CancellationToken | AbortSignal | null): CancellationToken | null;
}
export function createCancellationToken(): CancellationToken;
export class CancelledError extends SemalumeError {
  constructor(message?: string, options?: { reason?: unknown; details?: Record<string, unknown> });
  reason: unknown;
}
export interface StreamUpdate {
  kind: 'semalume.stream-update';
  schema_version: string;
  uri: string;
  version: number;
  byte_length: number;
  update: string;
  token_count: number;
  diagnostic_count: number;
}
export interface StreamerCheckpoint {
  kind: 'semalume.stream-checkpoint';
  schema_version: string;
  language: string;
  entry?: string | null;
  uri: string;
  version: number;
  text: string;
}
export interface StreamingTokenizerOptions {
  language?: string;
  entry?: string;
  uri?: string;
}
export class StreamingTokenizer {
  constructor(grammarJson: string, classificationJson: string, options?: StreamingTokenizerOptions);
  static resumeJson(grammarJson: string, classificationJson: string, checkpointJson: string, language?: string | null): StreamingTokenizer;
  static resume(grammarJson: string, classificationJson: string, checkpoint: StreamerCheckpoint | string, language?: string | null): StreamingTokenizer;
  appendJson(chunk: string): string;
  append(chunk: string): StreamUpdate;
  replaceJson(text: string): string;
  replace(text: string): StreamUpdate;
  replaceRangeJson(start: number, end: number, text: string): string;
  replaceRange(start: number, end: number, text: string): StreamUpdate;
  tokensJson(): string;
  tokens(): TokenStream | null;
  semanticTokensJson(encoding?: string): string;
  semanticTokens(encoding?: string): SemanticTokens;
  stateJson(): string;
  state(): Record<string, unknown>;
  checkpointJson(): string;
  checkpoint(): StreamerCheckpoint;
  cancel(): void;
  resetCancellation(): void;
  isCancelled(): boolean;
}
export interface FenceSnapshot {
  index: number;
  info: string;
  infoLanguage: string;
  meta: string;
  language: string | null;
  languageResolved: boolean;
  plaintext: boolean;
  unresolvedLanguage?: string;
  delimiter: { char: '`' | '~'; length: number };
  startOffset: number;
  contentStartOffset: number;
  code: string;
  tokens: ThemedToken[];
  lines: ThemedToken[][];
  html: string;
  complete: boolean;
  closed: boolean;
  unterminated: boolean;
}
export type FenceEvent = FenceSnapshot & { type: 'fence-open' | 'fence-update' | 'fence-close' } | { type: 'text'; text: string };
export interface FenceStreamOptions extends HighlighterOptions {
  highlighter?: SemalumeHighlighter;
  defaultLanguage?: string;
  token?: CancellationSource;
  cancellationToken?: CancellationSource;
  signal?: AbortSignal;
  onEvent?: (event: FenceEvent) => void;
  recordEvents?: boolean;
}
export interface FenceStreamResult {
  text: string;
  fences: FenceSnapshot[];
  cancelled: boolean;
  ended: boolean;
  cancelReason: unknown;
}
export class FenceStream {
  constructor(options?: FenceStreamOptions);
  readonly token: CancellationToken;
  readonly cancelled: boolean;
  readonly isCancelled: boolean;
  readonly cancelReason: unknown;
  readonly state: string;
  readonly pendingInfo: string;
  readonly pendingOpener: string;
  events: FenceEvent[];
  fences: FenceSnapshot[];
  text: string;
  push(chunk: string): FenceEvent[];
  end(): FenceEvent[];
  cancel(reason?: unknown): boolean;
  result(): FenceStreamResult;
  dispose(): void;
}
export const StreamingFenceTokenizer: typeof FenceStream;
export function createFenceStream(options?: FenceStreamOptions): FenceStream;
export function createStreamingFenceTokenizer(options?: FenceStreamOptions): FenceStream;
export function parseFences(markdown: string, options?: FenceStreamOptions): FenceStreamResult;
export function consumeFenceStream(source: string | Iterable<string> | AsyncIterable<string>, options?: FenceStreamOptions): Promise<FenceStreamResult>;
