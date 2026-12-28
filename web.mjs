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

export default semalume;
