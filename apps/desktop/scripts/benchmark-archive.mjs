// Run from apps/desktop with node scripts/benchmark-archive.mjs
import { createServer } from 'vite';
import { performance } from 'node:perf_hooks';
import assert from 'node:assert/strict';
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
await server.close();
const lines = (n) =>
  Array.from({ length: n }, (_, i) => ({
    speaker_id: 'speaker_' + (i % 8),
    start_ms: i * 5000,
    end_ms: i * 5000 + 4800,
    channel: 'System',
    text:
      'We will review the product roadmap and schedule the next planning session number ' +
      i +
      '.',
  }));
function measure(name, f, n = 11) {
  f();
  const times = [];
  for (let i = 0; i < n; i++) {
    const t = performance.now();
    f();
    times.push(performance.now() - t);
  }
  times.sort((a, b) => a - b);
  console.log(
    name,
    'p50_ms',
    times[n >> 1].toFixed(3),
    'max_ms',
    times[n - 1].toFixed(3),
  );
}
const segments = lines(360);
for (const count of [100, 500, 1000]) {
  const text = JSON.stringify(
    Array.from({ length: count }, (_, i) => ({
      id: String(i),
      data: {
        title: 'Planning session ' + i,
        language: 'en',
        createdAt: '2026-01-01T12:00:00Z',
        durationMs: 1800000,
        names: {},
        segments,
      },
    })),
  );
  measure(
    'parse ' + count,
    () => assert.equal(JSON.parse(text).length, count),
    5,
  );
  const items = JSON.parse(text);
  for (const q of ['', 'roadmap', 'no-match', 'number 359.']) {
    measure('search ' + count + ' ' + q, () =>
      assert.equal(
        filterMeetings(items, q).length,
        q === 'no-match' ? 0 : count,
      ),
    );
  }
}
for (const n of [1440, 7200]) {
  const rows = lines(n);
  measure('playback 1000 lookups ' + n, () => {
    let found = 0;
    for (let i = 0; i < 1000; i++) {
      const ms = ((i * 997) % n) * 5000;
      found += rows.findIndex((s) => s.start_ms <= ms && ms < s.end_ms);
    }
    assert.ok(found > 0);
  });
}
