import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
const server = await createServer({
  configFile: false,
  appType: 'custom',
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
const { askMeeting, resolveSource, Unsupported } = await server.ssrLoadModule(
  '/src/services/meetingChat.ts',
);
await server.close();
const m = {
  id: 'demo',
  data: { segments: [{ text: 'PRIVATE', start_ms: 1, end_ms: 2 }], names: {} },
};
const p = { id: 'one', base: 'http://localhost:1234/v1', model: 'test' };
let invoke, callback;
global.window = {
  __TAURI_INTERNALS__: {
    transformCallback(cb) {
      callback = cb;
      return 1;
    },
    invoke(...args) {
      return invoke(...args);
    },
  },
};
const send = (mode, stream) =>
  askMeeting(
    m,
    p,
    'question',
    mode,
    [],
    false,
    () => {},
    new AbortController().signal,
    stream,
  );
test('meeting chat sends a scoped Rust command and renders ordered events', async () => {
  const seen = [];
  invoke = async (name, args) => {
    assert.equal(name, 'llm_run');
    assert.equal(args.input.meetingId, 'demo');
    assert.equal(args.input.kind, 'meeting');
    assert.doesNotMatch(JSON.stringify(args.input), /PRIVATE|tool_calls/);
    callback({ index: 0, message: { delta: 'Mer' } });
    callback({ index: 1, message: { delta: 'haba' } });
    return { answer: 'Merhaba' };
  };
  assert.equal((await send('auto', (t) => seen.push(t))).answer, 'Merhaba');
  assert.deepEqual(seen, ['Mer', 'Merhaba', '']);
});
test('no implicit full transcript fallback after rejection', async () => {
  let n = 0;
  invoke = async () => {
    n++;
    throw 'TOOL_REQUEST_REJECTED';
  };
  await assert.rejects(send('auto'), Unsupported);
  assert.equal(n, 1);
});
test('source navigation rejects a changed time range', () => {
  assert.equal(resolveSource(m, { id: 1, at: 1, end: 2 }).text, 'PRIVATE');
  assert.equal(resolveSource(m, { id: 1, at: 1, end: 3 }), undefined);
});
