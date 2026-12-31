// Browser/ESM entry for the Semalume runtime.
//
//   import semalume, { init, createRuntime } from 'semalume/web.mjs';
//   await init();                       // fetches pkg-web/semalume_ts_bg.wasm
//   const runtime = new semalume.Runtime(grammarJson, classificationJson);
//
// `createRuntime` awaits initialization itself, so it can be used without
// awaiting `init` first. The CommonJS `index.js` facade is shared with Node:
// after `init()` resolves, every method on it is usable from the browser.
import semalume from './index.js';

export async function init(options) {
  return semalume.init(options);
}

export async function createRuntime(grammarJson, classificationJson, language, embedded, compiledPlanJson) {
  await semalume.init();
  return new semalume.Runtime(grammarJson, classificationJson, language, embedded, compiledPlanJson);
}

// Same adapter API path as Node, for browser/docs pipelines and the playground.
export const codeToHtml = semalume.codeToHtml;
export const codeToHtmlSync = semalume.codeToHtmlSync;
export const codeToTokens = semalume.codeToTokens;
export const codeToTokensSync = semalume.codeToTokensSync;
export const codeToTokensBase = semalume.codeToTokensBase;
export const createHighlighter = semalume.createHighlighter;
export const SemalumeHighlighter = semalume.SemalumeHighlighter;
export const markdownItPlugin = semalume.markdownItPlugin;
export const remarkSemalume = semalume.remarkSemalume;
export const rehypeSemalume = semalume.rehypeSemalume;
export const astroSemalume = semalume.astroSemalume;
export const prismPlugin = semalume.prismPlugin;
export const prismHighlight = semalume.prismHighlight;
export const createFenceStream = semalume.createFenceStream;
export const parseFences = semalume.parseFences;
export const consumeFenceStream = semalume.consumeFenceStream;
export const createCancellationToken = semalume.createCancellationToken;
export const CancellationToken = semalume.CancellationToken;
export const CancelledError = semalume.CancelledError;

export default semalume;
