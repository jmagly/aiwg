// Synthetic browser-control fixture: no sockets, browser installs or external requests.
import { readFile, writeFile } from 'node:fs/promises';

export async function fixtureDriver() {
  const html = await readFile(new URL('./page.html', import.meta.url), 'utf8');
  const calls = [];
  const controls = [...html.matchAll(/<(input|button)\b/g)].map((match, index) => ({ index, name: match[1] }));
  return {
    mode: 'synthetic browser-control', html, calls,
    navigate: async url => { calls.push(['navigate', url]); },
    resize: async width => { calls.push(['resize', width]); },
    screenshot: async file => {
      // A real small PNG fixture; review callbacks in tests are synthetic too.
      await writeFile(file, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'));
      calls.push(['screenshot', file]);
      return { file, overflow: false };
    },
    keyboard: async flows => {
      calls.push(['keyboard', flows]);
      return { controls, trace: controls.map(control => ({ key: 'Tab', focused: control.index })),
        unreachable: [], exhausted: false };
    },
    axe: async options => {
      calls.push(['axe', options]);
      return { status: 'scanned', source: 'synthetic project axe fixture', violations: [], incomplete: [] };
    },
    reducedMotion: async () => ({ matches: true, animations: 0 }),
    consoleErrors: async () => [],
    close: async () => { calls.push(['close']); },
  };
}
