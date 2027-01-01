import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
const server = await createServer({
  configFile: false,
  appType: 'custom',
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
const { research } = await server.ssrLoadModule('/src/services/memory.ts');
const { llm } = await server.ssrLoadModule('/src/services/llm.ts');
await server.close();
let invoke;
global.window = {
  __TAURI_INTERNALS__: {
    transformCallback() {
      return 1;
    },
    invoke(...args) {
      return invoke(...args);
    },
  },
};
test('archive chat delegates only to the Rust agent and restricts current context', async () => {
  const old = global.setTimeout;
  global.setTimeout = (...args) => old(...args).unref();
  try {
    const names = [];
    invoke = async (name, args) => {
      names.push(name);
      const q = args.input;
      assert.deepEqual(q.allowed, ['one']);
      assert.equal(q.current.recent.length, 12);
      assert.doesNotMatch(JSON.stringify(q), /HIDDEN/);
      assert.equal(q.kind, 'archive');
      return { answer: 'ok' };
    };
    const data = {
      title: 'Test',
      names: {},
      segments: Array.from({ length: 13 }, (_, i) => ({
        text: i ? 'row' : 'HIDDEN',
      })),
    };
    await research({
      provider: { id: 'x', base: 'demo', model: 'local' },
      previous: [],
      current: { id: 'm', data },
      question: 'When?',
      allowed: ['one'],
      signal: new AbortController().signal,
    });
    assert.deepEqual(names, ['llm_run']);
  } finally {
    global.setTimeout = old;
  }
});
test('abort targets just the active Rust request', async () => {
  const ctrl = new AbortController();
  const names = [];
  let id;
  invoke = async (name, args) => {
    names.push(name);
    if (name === 'llm_run') {
      id = args.requestId;
      ctrl.abort();
    } else assert.equal(args.requestId, id);
  };
  await assert.rejects(llm({}, ctrl.signal));
  assert.deepEqual(names, ['llm_run', 'llm_cancel']);
});
