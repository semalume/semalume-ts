'use strict';

// Drives worker.js inside a real Node worker_threads Worker (separate OS
// thread with its own wasm instance), exercising the same message protocol
// the browser Worker uses.
const assert = require('node:assert/strict');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const fixture = require('./fixture.cjs');

const WORKER_SCRIPT = `
const { parentPort, workerData } = require('node:worker_threads');
const { installWorkerScope } = require(workerData.workerModule);
const scope = {
  postMessage(message) {
    parentPort.postMessage(message);
  },
  onmessage: null,
};
installWorkerScope(scope);
parentPort.on('message', (request) => {
  scope.onmessage({ data: request });
});
`;

async function main() {
  const worker = new Worker(WORKER_SCRIPT, {
    eval: true,
    workerData: { workerModule: path.resolve(__dirname, '../worker.js') },
  });
  const pending = new Map();
  let nextId = 1;
  worker.on('message', (reply) => {
    const resolve = pending.get(reply.id);
    if (resolve) {
      pending.delete(reply.id);
      resolve(reply);
    }
  });
  const request = (message) =>
    new Promise((resolve) => {
      const id = nextId++;
      pending.set(id, resolve);
      worker.postMessage({ id, ...message });
    });

  try {
    const base = fixture.loadBaseTexts();
    const ping = await request({ op: 'ping' });
    assert.equal(ping.ok, true);
    assert.equal(ping.result.pong, true);

    const init = await request({
      op: 'init',
      config: {
        grammarJson: base.grammarText,
        classificationJson: base.semanticsText,
        language: 'json',
      },
    });
    assert.equal(init.ok, true);
    assert.equal(init.result.language, 'json');

    const tokenized = await request({ op: 'tokenize', input: '{"a": [1, true]}' });
    assert.equal(tokenized.ok, true);
    assert.ok(Array.isArray(tokenized.result.data) && tokenized.result.data.length > 0);

    const malformed = await request({ op: 'diagnostics', input: '{"a": ' });
    assert.equal(malformed.ok, true);
    assert.ok(malformed.result.some((entry) => entry.code === 'parse-recovery'));
  } finally {
    await worker.terminate();
  }
  console.log('worker_threads runtime: all passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
