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

export const RUNTIME_VERSION: string;

// Canonical JSON and SHA-256 helpers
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
  constructor(storage: BundleStorage, identity: { bundle_version: string; checksum: string });
  namespace: string;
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
  texts: { package: string; grammar: string; semantics: string };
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
export class BundleLoader {
  constructor(options?: Record<string, unknown>);
  static fromUrl(manifestUrl: string, options?: BundleLoadOptions): Promise<BundleLoader>;
  static fromPreloaded(preloaded: PreloadedBundle, options?: BundleLoadOptions): Promise<BundleLoader>;
  static fromDirectory(directory: string, options?: BundleLoadOptions): Promise<BundleLoader>;
  static fromPath(manifestPath: string, options?: BundleLoadOptions): Promise<BundleLoader>;
  manifest: BundleManifest;
  runtimeVersion: string;
  readonly bundleVersion: string;
  readonly checksum: string;
  readonly storage: BundleStorage | null;
  resolveLanguageId(token: string): Promise<string>;
  resolveLanguage(token: string): Promise<string>;
  loadVocabulary(): Promise<LoadedVocabulary>;
  loadLanguage(token: string): Promise<BundleLanguageHandle>;
  describeLanguages(): Promise<DescribedLanguage[]>;
  entries(): ArtifactRef[];
}
export function parseVersionString(version: string, label?: string): { major: number; minor: number; patch: number; raw: string };
export function compareVersions(left: string, right: string): number;
export function checkSchemaVersion(label: string, schemaVersion: string, supportedMajors?: number[]): void;
export function checkRuntimeCompat(manifest: BundleManifest, runtimeVersion: string): void;
export const SUPPORTED_SCHEMA_MAJORS: number[];
export function defaultFetch(url: string): Promise<unknown>;

// Worker handler and main-thread client
export interface WorkerInitConfig {
  language?: string;
  grammarJson?: string;
  grammar?: string;
  classificationJson?: string;
  semanticsJson?: string;
  semantics?: string;
  embedded?: Array<{ language: string; grammarJson: string; classificationJson: string }> | Array<Record<string, string>>;
  bundle?: PreloadedBundle | BundleLoader;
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
