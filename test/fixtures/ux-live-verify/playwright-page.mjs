// Minimal browser realm for executing adapter callbacks against the local fixture offline.
import vm from 'node:vm';
import { EventEmitter } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';

export async function fixturePage() {
  const html = await readFile(new URL('./page.html', import.meta.url), 'utf8');
  let focused = -1;
  const controls = [...html.matchAll(/<(input|button)\b/g)].map(match => ({
    tagName: match[1].toUpperCase(), textContent: match[1] === 'button' ? 'Save' : '',
    getClientRects: () => [1], getAttribute: () => null,
    matches: selector => selector === ':focus-visible', contains: () => false,
  }));
  const realm = vm.createContext({
    document: { controls, documentElement: { scrollWidth: 375 },
      querySelectorAll: () => controls, get activeElement() { return controls[focused] ?? null; },
      getAnimations: () => [] },
    innerWidth: 375, getComputedStyle: () => ({ visibility: 'visible' }),
    requestAnimationFrame: callback => callback(), matchMedia: () => ({ matches: true }),
  });
  const page = new EventEmitter();
  Object.assign(page, {
    html, realm, scripts: [], keys: [],
    goto: async () => {},
    setViewportSize: async ({ width }) => { realm.innerWidth = width; realm.document.documentElement.scrollWidth = width; },
    screenshot: async ({ path }) => writeFile(path, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64')),
    evaluate: async (callback, argument) => {
      realm.argument = argument;
      return vm.runInContext(`(${callback.toString()})(argument)`, realm);
    },
    addScriptTag: async script => {
      page.scripts.push(script);
      // URL attempts are recorded, never fetched. Tests may supply a fake source.
      if (!script.content) throw new Error('Network disabled in fixture');
      vm.runInContext(script.content, realm);
    },
    locator: () => ({ ariaSnapshot: async () => '- textbox Name\n- button Save' }),
    keyboard: { press: async key => {
      page.keys.push(key);
      if (key === 'Tab') focused = (focused + 1) % controls.length;
      if (key === 'Shift+Tab') focused = (focused + controls.length - 1) % controls.length;
    } },
    emulateMedia: async () => {}, close: async () => { page.closed = true; },
  });
  return page;
}
