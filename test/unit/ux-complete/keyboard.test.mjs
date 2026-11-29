// Exercise in-page keyboard evidence against the existing offline Playwright realm.
import { describe, expect, it } from 'vitest';
import { fixturePage } from '../../fixtures/ux-live-verify/playwright-page.mjs';
import { walkKeyboard } from '../../../agentic/code/addons/browser-control/scripts/ux-keyboard.mjs';

describe('keyboard evidence names', () => {
  it('resolves label-for, selects, ordered ID references, wrapping and multiple labels before fallbacks', async () => {
    const page = await fixturePage('./keyboard.html');
    const result = await walkKeyboard(page);
    expect(result.controls.map(control => control.name)).toEqual([
      'Weekly summary', 'Reminder frequency', 'address Contact', 'Explicit name',
      'Wrapped choice', 'First label Second label', 'Title fallback', 'Placeholder fallback',
      'Save changes', 'field-fallback', 'INPUT',
    ]);
    expect(result.unreachable).toEqual([]);
    expect(result.exhausted).toBe(false);
    expect(result.trace[1].controls[1].name).toBe('Reminder frequency');
  });

  it('bounds long names after normalizing whitespace', async () => {
    const page = await fixturePage();
    page.realm.document.controls[0].getAttribute = name => name === 'aria-label' ? `  ${'long '.repeat(30)} ` : null;
    expect((await walkKeyboard(page)).controls[0].name).toBe('long '.repeat(30).trim().slice(0, 100));
  });
});

describe('keyboard sequence focus reset', () => {
  it('starts the walk and each built-in/custom flow at the root despite prior focus', async () => {
    const page = await fixturePage();
    page.realm.document.controls[1].focus();
    const result = await walkKeyboard(page, [
      { name: 'first', keys: ['Tab', 'Tab', 'Enter'] },
      { name: 'second', keys: ['Tab', 'Enter'] },
      { name: 'repeat', keys: ['Tab', 'Tab', 'Enter'] },
    ]);
    expect(result.trace[0]).toMatchObject({ key: 'Tab', focused: 0 });
    expect(result.trace.find(step => step.flow === 'reverse and dismiss')).toMatchObject({ key: 'Shift+Tab', focused: 1 });
    for (const flow of ['first', 'second', 'repeat']) {
      expect(result.trace.find(step => step.flow === flow)).toMatchObject({ key: 'Tab', focused: 0 });
    }
    expect(result.trace.filter(step => step.key === 'Enter').map(step => step.focused)).toEqual([1, 0, 1]);
    const alone = await walkKeyboard(await fixturePage(), [{ name: 'first', keys: ['Tab', 'Tab', 'Enter'] }]);
    expect(result.trace.filter(step => step.flow === 'first')).toEqual(alone.trace.filter(step => step.flow === 'first'));
    expect(page.realm.document.documentElement.getAttribute('tabindex')).toBeNull();
  });

  it('resets before a bounded walk and retains an existing root tabindex', async () => {
    const page = await fixturePage();
    const root = page.realm.document.documentElement;
    root.setAttribute('tabindex', '0');
    page.realm.document.controls[0].focus();
    const result = await walkKeyboard(page, [{ name: 'restart', keys: ['Tab'] }], 1);
    expect(result.trace[0].focused).toBe(0);
    expect(result.trace.at(-1)).toMatchObject({ flow: 'restart', key: 'Tab', focused: 0 });
    expect(result.exhausted).toBe(true);
    expect(root.getAttribute('tabindex')).toBe('0');
  });
});
