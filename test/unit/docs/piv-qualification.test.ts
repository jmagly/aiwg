// Public PIV setup stays truthful about user qualification, human consent and shipped flags.
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parsePivArguments } from '../../../tools/security/piv/qualification-input.mjs';
import { parseRegistryArgs } from '../../../src/effects/host-registry/arguments.js';
const read = (path: string) => readFileSync(path, 'utf8');
const guide = read('docs/guides/piv-qualification-operator.md');
it('the user walkthrough uses the shipped qualification grammar', () => {
  const command = guide.replace(/\\\n\s*/g, ' ').match(/^node \/opt\/aiwg\/tools\/security\/qualify-piv-signer.mjs .+--interactive$/m)![0];
  const args = command.match(/'[^']*'|"[^"]*"|\S+/g)!.slice(2).map(w => w.replace(/^["']|["']$/g, ''));
  args[args.indexOf('--workspace') + 1] = '/home/user/work';
  args[args.indexOf('--evidence-dir') + 1] = '/home/user/evidence';
  expect(parsePivArguments(args)).toMatchObject({ interactive: true, 'root-slot': '9a', 'approval-slot': '9c' });
  for (const match of guide.matchAll(/^aiwg effect keys (?:register|enroll) (.*)\n  (.*)$/gm)) {
    expect(() => parseRegistryArgs((match[1] + ' ' + match[2]).split(/\s+/))).not.toThrow();
  }
});
it('explains fresh workspace, the fixed deadline and every human failure exercise', () => {
  expect(guide).toMatch(/^# Qualify your own YubiKey/);
  for (const phrase of ['about\n20 minutes', 'Accept by HH:MM', 'one hour', 'empty and never\nenrolled', 'second terminal',
    '**cancel:**', '**remove:**', '**deadline:**', 'real projects afterwards', '#5113']) expect(guide).toContain(phrase);
  expect(guide).not.toMatch(/useradd|aiwg-piv-fixture|HARDWARE_SIGNING_QUALIFIED = false/);
});
it('all public status pages describe available Linux hardware and scoped qualification', () => {
  for (const path of ['hardware-keys/index.md', 'hardware-keys/yubikey-piv.md', 'key-storage-options.md']) {
    const text = read('docs/security/' + path);
    expect(text).toMatch(/available on Linux|Available on Linux/); expect(text).toContain('#5113');
    expect(text).not.toMatch(/HARDWARE_SIGNING_QUALIFIED.? (?:is |= )?false|file keys only/);
  }
});
it('source and plugin signed-role references preserve the human qualification handoff', () => {
  for (const base of ['agentic/code/addons/aiwg-utils', 'agentic/code/plugins/utils']) for (const skill of ['steward', 'aiwg-doctor']) {
    const text = read(`${base}/skills/${skill}/references/signed-roles.md`);
    expect(text).toContain('Human only'); expect(text).toContain('never run qualification or signing for them');
    expect(text).toContain('piv-qualification-operator.md'); expect(text).toContain('#5113');
  }
});
