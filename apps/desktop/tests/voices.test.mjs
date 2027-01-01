import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
const server = await createServer({
  configFile: false,
  appType: 'custom',
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
const preferences = new Map();
Object.defineProperty(globalThis, 'localStorage', {
  value: { getItem: (k) => preferences.get(k) },
  configurable: true,
});
const { ready, available, eligible, profileTarget, speakerEdit } = await server.ssrLoadModule(
  '/src/services/voices.ts',
);
await server.close();
const m = {
  data: { source: 'both', names: {}, segments: [] },
  wavPath: null,
  bytes: 0,
};
test('voice recognition defaults off and requires remote audio', () => {
  assert.equal(available(m, true), false);
  preferences.set('voice.recognition', 'on');
  assert.equal(available(m, true), true);
  assert.equal(available(m, false), false);
  const archive = { ...m, wavPath: 'recording.wav', bytes: 10000 };
  assert.equal(available(archive, false), true);
  assert.equal(available({ ...archive, missing: true }, false), false);
  assert.equal(available({ ...m, data: { source: 'mic' } }, true), false);
  assert.equal(eligible('Sen'), false);
  assert.equal(eligible('speaker_unknown'), false);
  for (let n = 0; n < 8; n++) assert.equal(eligible('speaker_' + n), true);
  assert.equal(eligible('speaker_8'), false);
  assert.equal(eligible('speaker_10'), false);
});
test('short clips and assigned speakers do not trigger automatic queries', () => {
  const segment = (speaker_id, end_ms = 2800) => ({
    speaker_id,
    start_ms: 0,
    end_ms,
  });
  const rows = Array.from({ length: 5 }, () => segment('speaker_0'));
  const run = (segments, names = {}) => ready({ data: { segments, names } });
  assert.deepEqual(
    run([...rows.slice(1), segment('speaker_0', 2400), segment('Sen')]),
    [],
  );
  assert.deepEqual(run(rows), [{ key: 'speaker_0', batch: 1 }]);
  assert.deepEqual(run(rows.concat(rows)), [{ key: 'speaker_0', batch: 2 }]);
  assert.deepEqual(run(rows, { speaker_0: 'Name' }), []);
});

test('confirming another slot of the same person combines both timelines', () => {
  const hit = { id: 'p1', name: 'Örnek Kişi' };
  const meeting = { data: {
    names: { speaker_1: 'Örnek Kişi', Sen: 'Örnek Kişi' },
    segments: ['speaker_1', 'speaker_2', 'Sen'].map((speaker_id, i) => ({
      speaker_id, start_ms: 0, end_ms: [745000, 79000, 5000][i],
    })),
  } };
  const target = profileTarget(meeting, 'speaker_2', hit);
  assert.equal(target, 'speaker_1');
  const result = speakerEdit(meeting, 'speaker_2', hit.name, target, hit.id);
  assert.deepEqual(result.segments.map(s => s.speaker_id), ['speaker_1', 'speaker_1', 'Sen']);
  assert.equal(result.segments.filter(s => s.speaker_id === target)
    .reduce((sum, s) => sum + s.end_ms - s.start_ms, 0), 824000);
  assert.equal(result.speakerProfiles[target], hit.id);
  assert.equal(profileTarget({data: result}, 'speaker_3', {...hit, name: 'Updated'}), target);
  assert.equal(profileTarget({data: result}, 'speaker_3', {...hit, id: 'other'}), '');
  meeting.data.names.speaker_2 = hit.name;
  assert.equal(profileTarget(meeting, 'speaker_3', hit), null);
});
