import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
const server = await createServer({
  configFile: false,
  appType: 'custom',
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
  esbuild: { jsx: 'automatic' },
});
const { filterMeetings } = await server.ssrLoadModule(
  '/src/components/Catalog.tsx',
);
const { signalState } = await server.ssrLoadModule(
  '/src/hooks/useProtection.ts',
);
const { speakingTimes, nearestLine, suggestTitle } = await server.ssrLoadModule(
  '/src/services/meetingInsights.ts',
);
const { newestFirst } = await server.ssrLoadModule(
  '/src/services/meetingStorage.ts',
);
const { titleFromFile, localMinute } = await server.ssrLoadModule(
  '/src/components/AudioImport.tsx',
);
await server.close();
test('import keeps the selected local meeting minute and only strips the last extension', () => {
  assert.equal(titleFromFile('İstanbul.2026.Ürün.M4A'), 'İstanbul.2026.Ürün');
  assert.equal(titleFromFile('.wav'), '.wav');
  const date = new Date(2026, 9, 14, 9, 5);
  assert.equal(localMinute(date), '2026-10-14T09:05');
  assert.equal(new Date(localMinute(date)).getTime(), date.getTime());
});
test('a backdated import belongs at the original meeting date', () => {
  const items = [1, 3, 2].map((n) => ({
    data: { createdAt: '2026-01-0' + n + 'T00:00:00Z' },
  }));
  assert.deepEqual(newestFirst(items), [items[1], items[2], items[0]]);
});

test('silent heartbeats and stalled audio require distinct warnings', () => {
  assert.equal(signalState(60000, 59999, 0), 'quiet');
  assert.equal(signalState(60000, 50000, 0), 'missing');
  assert.equal(signalState(60001, 60001, 60000), 'ok');
});
const data = {
  title: 'Demo',
  language: 'tr',
  names: {},
  createdAt: new Date().toISOString(),
  segments: [
    {
      speaker_id: 'b',
      start_ms: 9000,
      end_ms: 15000,
      text: 'Öncelikler ve takvim',
    },
    { speaker_id: 'a', start_ms: 0, end_ms: 4000, text: 'Merhaba arkadaşlar' },
    { speaker_id: 'a', start_ms: 2000, end_ms: 5000, text: 'Takvim' },
  ],
};
test('overlapping intervals count once per speaker without changing input order', () => {
  const { totals, total } = speakingTimes(data);
  assert.equal(total, 11000);
  assert.equal(totals.get('a'), 5000);
  assert.equal(data.segments[0].speaker_id, 'b');
});
test('bookmarks seek the closest transcript even in a pause', () => {
  assert.equal(nearestLine(data, 8200), 0);
  assert.equal(nearestLine(data, 4400), 2);
  assert.equal(nearestLine({ segments: [] }, 0), -1);
});
test('local suggestions leave the saved title untouched and omit greetings', () => {
  assert.match(suggestTitle(data), /takvim/i);
  assert.equal(data.title, 'Demo');
  assert.equal(suggestTitle({ segments: [data.segments[1]] }), '');
});
test('catalog returns first match and respects filters', () => {
  assert.equal(filterMeetings([{ data }], 'öncelik')[0].i, 0);
  assert.deepEqual(filterMeetings([{ data }], 'takvim', 'Tümü', true), []);
});
