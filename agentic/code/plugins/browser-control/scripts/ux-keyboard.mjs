// Collect actual keyboard focus and reachability evidence for human review.
export async function walkKeyboard(page, flows = [], maxTabs = 100) {
  const sample = () => page.evaluate(() => {
    const visible = element => Boolean(element.getClientRects().length)
      && getComputedStyle(element).visibility !== 'hidden';
    const controls = [...document.querySelectorAll('a[href],button,input:not([type=hidden]),select,textarea,[tabindex],[contenteditable=true],[role=button],[role=checkbox],[role=radio],[role=tab]')]
      .filter(element => visible(element) && !element.matches(':disabled,[aria-disabled=true]'));
    const active = document.activeElement;
    const exact = controls.indexOf(active);
    return { controls: controls.map((element, index) => ({ index, name: element.getAttribute('aria-label')
      || element.textContent?.trim().slice(0, 100) || element.getAttribute('name') || element.tagName })),
    focused: exact >= 0 ? exact : controls.findIndex(element => element.contains(active)),
    focusVisible: active?.matches(':focus-visible') ?? false };
  });
  const initial = await sample();
  const trace = [];
  const reached = new Set();
  let cycle = false;
  for (let index = 0; index < maxTabs; index++) {
    await page.keyboard.press('Tab');
    const state = await sample();
    trace.push({ key: 'Tab', ...state });
    if (state.focused >= 0) {
      if (reached.has(state.focused)) { cycle = true; break; }
      reached.add(state.focused);
    } else if (initial.controls.length === 0) { cycle = true; break; }
  }
  for (const flow of [{ name: 'reverse and dismiss', keys: ['Shift+Tab', 'Escape'] }, ...flows]) {
    for (const key of flow.keys) {
      await page.keyboard.press(key);
      const state = await sample();
      trace.push({ flow: flow.name, key, ...state });
      if (state.focused >= 0) reached.add(state.focused);
    }
  }
  return { controls: initial.controls, trace, exhausted: !cycle,
    unreachable: initial.controls.filter(control => !reached.has(control.index)).map(control => control.name) };
}
