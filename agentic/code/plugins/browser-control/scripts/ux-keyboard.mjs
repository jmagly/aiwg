// Collect actual keyboard focus and reachability evidence for human review.
export async function walkKeyboard(page, flows = [], maxTabs = 100) {
  const resetFocus = () => page.evaluate(() => {
    // Focusing the root resets sequential navigation; blurring alone does not.
    const root = document.documentElement;
    const tabindex = root.getAttribute('tabindex');
    try {
      root.setAttribute('tabindex', '-1');
      root.focus({ preventScroll: true });
    } finally {
      if (tabindex === null) root.removeAttribute('tabindex');
      else root.setAttribute('tabindex', tabindex);
    }
  });
  const sample = () => page.evaluate(() => {
    const text = value => (value ?? '').replace(/\s+/g, ' ').trim();
    const name = element => {
      const labelledBy = text(element.getAttribute('aria-labelledby')).split(' ')
        .map(id => text(document.getElementById(id)?.textContent)).filter(Boolean).join(' ');
      const labels = [...(element.labels ?? [])].map(label => text(label.textContent)).filter(Boolean).join(' ');
      return (labelledBy || text(element.getAttribute('aria-label')) || labels
        || text(element.getAttribute('title')) || text(element.getAttribute('placeholder'))
        || text(element.textContent) || text(element.getAttribute('name')) || element.tagName).slice(0, 100);
    };
    const visible = element => Boolean(element.getClientRects().length)
      && getComputedStyle(element).visibility !== 'hidden';
    const controls = [...document.querySelectorAll('a[href],button,input:not([type=hidden]),select,textarea,[tabindex],[contenteditable=true],[role=button],[role=checkbox],[role=radio],[role=tab]')]
      .filter(element => visible(element) && !element.matches(':disabled,[aria-disabled=true]'));
    const active = document.activeElement;
    const exact = controls.indexOf(active);
    return { controls: controls.map((element, index) => ({ index, name: name(element) })),
    focused: exact >= 0 ? exact : controls.findIndex(element => element.contains(active)),
    focusVisible: active?.matches(':focus-visible') ?? false };
  });
  await resetFocus();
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
    await resetFocus();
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
