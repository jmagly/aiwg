// Minimal browser realm for executing adapter callbacks against the local fixture offline.
import vm from 'node:vm';
import { EventEmitter } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';

export async function fixturePage(file = './page.html') {
  const html = await readFile(new URL(file, import.meta.url), 'utf8');
  let focused = -1;
  const text = source => source.replace(/<[^>]+>/g, '');
  const attributes = source => new Map([...source.matchAll(/([\w-]+)="([^"]*)"/g)].map(match => [match[1], match[2]]));
  // Only the fixture's simple labels, references and controls are modeled here.
  const labels = [...html.matchAll(/<label\b([^>]*)>([\s\S]*?)<\/label>/g)]
    .map(match => ({ attributes: attributes(match[1]), source: match[2], textContent: text(match[2]) }));
  const controls = [...html.matchAll(/<(input|button|select|textarea)\b([^>]*)>(?:([\s\S]*?)<\/\1>)?/g)].map(match => {
    const attrs = attributes(match[2]);
    return {
      tagName: match[1].toUpperCase(), textContent: text(match[3] ?? ''),
      labels: labels.filter(label => (attrs.has('id') && label.attributes.get('for') === attrs.get('id'))
        || label.source.includes(match[0])),
      getClientRects: () => [1], getAttribute: name => attrs.get(name) ?? null,
      matches: selector => selector === ':focus-visible', contains: () => false,
    };
  });
  // Focus methods use the completed array, just as DOM nodes share their document.
  controls.forEach((control, index) => { control.focus = () => { focused = index; }; });
  const ids = new Map([...html.matchAll(/<([\w-]+)\b([^>]*)>([^<]*)<\/\1>/g)]
    .map(match => [attributes(match[2]).get('id'), { textContent: match[3] }]));
  const rootAttributes = new Map();
  const documentElement = { scrollWidth: 375,
    matches: () => false,
    getAttribute: name => rootAttributes.get(name) ?? null,
    setAttribute: (name, value) => rootAttributes.set(name, value),
    removeAttribute: name => rootAttributes.delete(name),
    focus: () => { focused = -1; },
  };
  const realm = vm.createContext({
    document: { controls, documentElement, getElementById: id => ids.get(id) ?? null,
      querySelectorAll: () => controls, get activeElement() { return controls[focused] ?? documentElement; },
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
      if (key === 'Shift+Tab') focused = focused < 0 ? controls.length - 1 : (focused + controls.length - 1) % controls.length;
    } },
    emulateMedia: async () => {}, close: async () => { page.closed = true; },
  });
  return page;
}
