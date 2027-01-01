import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
const server = await createServer({
  configFile: false,
  appType: 'custom',
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
  esbuild: { jsx: 'automatic' },
});
const { NotePreview, MeetingNotes } = await server.ssrLoadModule(
  '/src/components/Notes.tsx',
);
await server.close();
const text =
  '## Toplantı Özeti\n\n**Karar**\n\n- Bir\n- İki\n\n| İş | Kişi |\n| --- | --- |\n| Test | Ali |\n\n![Resim](https://example.com/image)\n\n<script>alert(1)</script>';
test('draft starts in Markdown preview and offers editing', () => {
  const html = renderToStaticMarkup(
    createElement(NotePreview, { text, onChange: () => {} }),
  );
  assert.match(html, /aria-pressed="true"/);
  assert.match(html, /<h2>Toplantı Özeti<\/h2>/);
  assert.match(html, /<strong>Karar<\/strong>/);
  assert.match(html, /<li>Bir<\/li>/);
  assert.match(html, /<table>/);
  assert.doesNotMatch(html, /<textarea|<img|<script|example.com/);
});
test('saved notes render Markdown including questions added from chat', () => {
  const notes = {
    text: text + '\n\n### Soru\n\nYanıt',
    createdAt: new Date().toISOString(),
  };
  const html = renderToStaticMarkup(
    createElement(MeetingNotes, {
      meeting: { data: { title: 'Demo', notes } },
      requestClose: { current: null },
    }),
  );
  assert.match(html, /<h3>Soru<\/h3>/);
  assert.doesNotMatch(html, /<textarea|<img|<script/);
});
