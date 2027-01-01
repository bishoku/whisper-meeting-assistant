import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
const server = await createServer({
  configFile: false,
  appType: 'custom',
  esbuild: { jsx: 'automatic' },
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
const { panelWidth } = await server.ssrLoadModule(
  '/src/components/ResizablePanel.tsx',
);
const { ChatAnswer } = await server.ssrLoadModule(
  '/src/components/ChatAnswer.tsx',
);
await server.close();
test('bounded panel width and responsive default', () => {
  assert.equal(panelWidth(0, 1100), 374);
  assert.equal(panelWidth(0, 1600), 410);
  assert.equal(panelWidth(550, 1150), 550);
  assert.equal(panelWidth(550, 800), 400);
  assert.equal(panelWidth(12, 1000), 340);
});
const render = (text) =>
  renderToStaticMarkup(createElement(ChatAnswer, { text }));
test('assistant formats GFM, code, tasks and tables', () => {
  const html = render(
    '## Kararlar\n\n- [x] **Plan**\n\n| İş | Kim |\n|---|---|\n| Test | Can |\n\n```js\nconst n = 1;\n```',
  );
  for (const tag of [
    '<h2>Kararlar</h2>',
    '<strong>Plan</strong>',
    'checkbox',
    '<table>',
    '<td>Can</td>',
    '<pre><code',
  ])
    assert.ok(html.includes(tag), html);
});
test('no raw HTML, remote images or navigation in chat', () => {
  const html = render(
    '<script>alert(1)</script>\n\n![alt](https://example.com/i.png) [link](javascript:alert) [site](https://example.org)',
  );
  assert.doesNotMatch(html, /<script|<img|href=|javascript:|i\.png/);
  assert.match(html, /example.org/);
});
