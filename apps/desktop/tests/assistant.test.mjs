import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
const server = await createServer({
  configFile: false,
  appType: 'custom',
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
const { Session, makePlan, parseAnalysis, contextFor } =
  await server.ssrLoadModule('/src/services/assistant.ts');
const { outputLanguage } = await server.ssrLoadModule(
  '/src/services/outputLanguage.ts',
);
await server.close();
Object.defineProperty(globalThis, 'localStorage', {
  value: new Map(),
  configurable: true,
});
globalThis.localStorage.getItem = (k) => globalThis.localStorage.get(k);
const line = (n, text = 'Hello') => ({
  speaker_id: 's',
  start_ms: n,
  end_ms: n + 1,
  text,
});
const meeting = (...segments) => ({
  id: 'm',
  data: { segments, names: { s: 'Speaker' }, durationMs: 1000 },
});
const body = JSON.stringify({
  summary: 'Overview',
  questions: [
    { text: 'When?', at: 1 },
    { text: 'When?', at: 1 },
  ],
  actions: [{ text: 'Deploy', owner: 'S', due: 'Fri', at: 500 }],
  decisions: [],
});
const fixture = (call, opts = {}) =>
  new Session(
    { ...makePlan(), ...opts },
    { id: 'demo', name: 'demo', base: 'https://example.org', model: 'demo' },
    [],
    () => {},
    call,
  );
test('only directly selected snapshots contribute context', () => {
  const snapshot = {
    ...parseAnalysis(body, new Set([1]), []),
    version: 1,
    references: [{ title: 'nested' }],
    transcript: 'never',
  };
  const prior = { ...meeting(line(1, 'SENSITIVE')), snapshot };
  prior.data.title = 'Review';
  prior.data.notes = { text: 'PRIVATE' };
  const context = contextFor({ ...makePlan(), links: ['m', 'empty'] }, [
    prior,
    { id: 'empty', data: {} },
  ]);
  assert.equal(context.length, 1);
  assert.match(context[0].analysis, /Deploy/);
  assert.doesNotMatch(
    JSON.stringify(context),
    /nested|never|SENSITIVE|PRIVATE/,
  );
});
test('incremental analysis handles late segments, pause, errors and no changes', async () => {
  const requests = [];
  let invalid = false;
  const s = fixture(async (req) => {
    requests.push(req.payload);
    return { text: invalid ? 'invalid' : body, tokens: 7 };
  });
  const m = meeting(line(1), line(3));
  await s.run(m, 'timer');
  await s.run(m, 'timer');
  assert.equal(requests.length, 1);
  assert.equal(s.snapshot.questions.length, 1);
  assert.equal(s.snapshot.actions[0].at, undefined);
  s.hide('When?');
  s.pause(true);
  const privateLine = line(4, 'do not send');
  s.skip([privateLine]);
  m.data.segments.push(privateLine);
  await s.run(m, 'manual');
  s.pause(false);
  m.data.segments.splice(1, 0, line(2));
  invalid = true;
  const saved = s.snapshot;
  await s.run(m, 'manual');
  assert.equal(s.snapshot, saved);
  assert.ok(s.error);
  invalid = false;
  await s.finish(m);
  assert.deepEqual(requests[2].newLines, [[2, 'Speaker', 'Hello']]);
  assert.doesNotMatch(JSON.stringify(requests), /do not send/);
  assert.equal(s.snapshot.questions.length, 0);
  assert.equal(s.snapshot.count, 3);
  assert.equal(s.tokens, 21);
});
test('in-flight work is serialized, final drain includes later speech', async () => {
  const sent = [];
  let release;
  const s = fixture(async (req) => {
    sent.push(req);
    if (sent.length === 1) await new Promise((r) => (release = r));
    return { text: body };
  });
  const m = meeting(line(1));
  s.run(m, 'timer');
  s.run(m, 'manual');
  m.data.segments.push(line(2));
  const end = s.finish(m);
  assert.equal(sent.length, 1);
  release();
  await end;
  assert.equal(sent.length, 2);
  assert.equal(s.snapshot.count, 2);
  assert.ok(s.estimated);
});
test('manual mode, private chat, closing request and independent output language', async () => {
  localStorage.set('language.live', 'en');
  assert.equal(outputLanguage('notes'), 'Turkish');
  const sent = [];
  const s = fixture(
    async (req) => {
      sent.push(req);
      return { text: sent.length === 1 ? 'PRIVATE_CHAT' : body };
    },
    { interval: 0 },
  );
  const m = meeting(line(1));
  await s.run(m, 'chat', 'PRIVATE_QUESTION');
  await s.run(m, 'closing');
  assert.equal(sent[1].payload.closing, true);
  assert.equal(sent[0].language, 'English');
  assert.equal(sent[1].language, 'English');
  assert.doesNotMatch(JSON.stringify(sent[1].payload), /PRIVATE/);
  assert.doesNotMatch(JSON.stringify(s.snapshot), /PRIVATE/);
  m.data.segments.push(line(5));
  await s.finish(m);
  assert.equal(sent.length, 2);
  localStorage.clear();
});
test('pausing discards late results and prevents a final request', async () => {
  let count = 0;
  const s = fixture(async () => {
    count++;
    return { text: body };
  });
  const m = meeting(line(1));
  s.run(m, 'timer');
  s.pause(true);
  await s.finish(m);
  assert.equal(count, 1);
  assert.equal(s.snapshot, undefined);
});

test('cumulative analysis keeps long fields and all decisions but only three questions', () => {
  const text = 'Toplantı '.repeat(900);
  const actions = Array.from({ length: 60 }, (_, i) => ({
    text: text + i,
    owner: text,
    due: text,
    at: 0,
  }));
  const raw = {
    summary: text,
    closing: text,
    actions,
    decisions: actions,
    questions: actions,
  };
  const state = parseAnalysis(JSON.stringify(raw), new Set([0]), []);
  assert.equal(state.summary, text.trim());
  assert.equal(state.closing, text.trim());
  assert.equal(state.decisions.length, 60);
  assert.equal(state.actions[59].text, text + 59);
  assert.equal(state.actions[59].owner, text.trim());
  assert.equal(state.actions[59].due, text.trim());
  assert.equal(state.questions.length, 3);
});

test('stopping a live question ignores late replies and permits another question', async () => {
  let resolve;
  const session = fixture(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const m = meeting(line(1));
  const pending = session.run(m, 'chat', 'First');
  assert.equal(session.chatting, true);
  session.cancelChat();
  resolve({ text: 'Late reply', tokens: 5 });
  await pending;
  assert.equal(session.chat.length, 0);
  assert.equal(session.chatting, false);
  const next = session.run(m, 'chat', 'Second');
  resolve({ text: 'New reply', tokens: 5 });
  await next;
  assert.equal(session.chat[0].answer, 'New reply');
});
