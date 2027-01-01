import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
const server = await createServer({
  configFile: false,
  appType: 'custom',
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
const prefs = new Map();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k) => prefs.get(k) ?? null,
    setItem: (k, v) => prefs.set(k, v),
  },
});
const { setAppLanguage, locale, msg, meetingDefault, errorMessage } =
  await server.ssrLoadModule('/src/i18n.ts');
const { outputLanguage } = await server.ssrLoadModule(
  '/src/services/outputLanguage.ts',
);
const { Session, makePlan, labels } = await server.ssrLoadModule(
  '/src/services/assistant.ts',
);
const { speaker, sourceLabel } = await server.ssrLoadModule(
  '/src/services/meetingStorage.ts',
);
const { askMeeting } = await server.ssrLoadModule(
  '/src/services/meetingChat.ts',
);
const { exportToTxt } = await server.ssrLoadModule(
  '/src/utils/exportTranscript.ts',
);
await server.close();
test.beforeEach(() => {
  prefs.clear();
  setAppLanguage('tr');
});
test('UI, meeting defaults and explicit output choices are independent', () => {
  assert.equal(meetingDefault(), 'tr');
  assert.equal(msg('Ayarlar'), 'Ayarlar');
  prefs.set('language.notes', 'tr');
  setAppLanguage('en');
  assert.equal(locale(), 'en-US');
  assert.equal(msg('Ayarlar'), 'Settings');
  assert.equal(labels.decisions, 'Confirmed decisions');
  assert.equal(meetingDefault(), 'en');
  assert.equal(outputLanguage('notes', 'en'), 'Turkish');
  assert.equal(outputLanguage('live', 'tr'), 'English');
  prefs.set('language.speech', 'tr');
  prefs.set('language.live', 'meeting');
  assert.equal(meetingDefault(), 'tr');
  assert.equal(outputLanguage('live', 'en'), 'English');
  assert.equal(outputLanguage('live'), 'Turkish');
  assert.equal(prefs.get('language.ui'), 'en');
});
test('only labels, known errors and export headers are translated', () => {
  const m = { data: { names: { speaker_0: 'İpek' } } };
  setAppLanguage('en');
  assert.equal(speaker(m, 'Sen'), 'You');
  assert.equal(speaker(m, 'speaker_0'), 'İpek');
  assert.equal(speaker(m, 'speaker_1'), 'Speaker 2');
  assert.equal(
    sourceLabel({ source: 'both', sourceName: 'Teams + mikrofon' }),
    'Teams + microphone',
  );
  assert.match(
    errorMessage(
      'Sağlayıcı 120 saniye içinde yanıtı tamamlayamadı. Düşünme modunu ve zaman aşımını kontrol et.',
    ),
    /120 seconds/,
  );
  const txt = exportToTxt({
    title: 'test',
    durationMs: 1200,
    segments: [
      { text: 'Ayarlar', speaker_id: 'Sen', start_ms: 0, end_ms: 1000 },
    ],
    getSpeakerDisplayName: (id) => speaker(m, id),
  });
  assert.match(txt, /Duration:/);
  assert.match(txt, /You: Ayarlar/);
});
test('live and archive prompts resolve output independently from spoken language', async () => {
  const m = {
    data: {
      language: 'en',
      names: {},
      segments: [
        { text: 'Welcome', speaker_id: 'Sen', start_ms: 0, end_ms: 500 },
      ],
      durationMs: 500,
    },
  };
  const provider = {
    id: 'p',
    model: 'm',
    base: 'http://localhost:1234/v1',
    generation: { live: { timeout: 120 } },
  };
  let system;
  prefs.set('language.live', 'meeting');
  const s = new Session(
    makePlan(),
    provider,
    [],
    () => {},
    async (args) => {
      system = args.language;
      return { text: '{"summary":"Welcome"}' };
    },
  );
  await s.run(m, 'timer');
  assert.equal(system, 'English');
  prefs.set('language.live', 'tr');
  let sent;
  global.window = {
    __TAURI_INTERNALS__: {
      transformCallback() {
        return 1;
      },
      invoke: async (cmd, args) => {
        sent = args.input;
        return { answer: 'Merhaba' };
      },
    },
  };
  await askMeeting(
    m,
    provider,
    'What happened?',
    'auto',
    [],
    false,
    () => {},
    new AbortController().signal,
  );
  assert.equal(sent.language, 'Turkish');
  assert.equal(sent.kind, 'meeting');
  assert.equal(m.data.language, 'en');
});
