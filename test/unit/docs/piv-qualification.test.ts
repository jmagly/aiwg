// Public PIV setup stays truthful about user qualification, human consent and shipped flags.
import { spawnSync } from 'node:child_process';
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
  for (const phrase of ['about\n20 minutes', 'Accept by HH:MM', 'one hour', 'empty and never enrolled', 'second terminal',
    '**cancel:**', '**remove:**', '**deadline:**', 'real projects afterwards', '#5113']) expect(guide).toContain(phrase);
  expect(guide).not.toMatch(/useradd|aiwg-piv-fixture|HARDWARE_SIGNING_QUALIFIED = false/);
});
it('D01/D04/D07/D11 document pre-registration execution, actual hardware recovery and bounded resume', () => {
  for (const phrase of ['operator-owned executable input', 'before the\nregistration plan is reviewed',
    'Hardware tools have no in-place repin command', 'repins only the OS native credential tool',
    'expires after **24 hours**', 'up to 24 hours', 'expired root cannot be resumed',
    'Resume a run-owned workspace with its original evidence directory', 'PIV_ADMINISTRATIVE_GRANT_REQUIRED',
    'PIV_INVALIDATION_SET_GREW']) expect(guide).toContain(phrase);
  expect(guide).not.toContain('`--workspace` must be **empty and never');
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

it('all public references preserve file keys as default and normal-account hardware qualification', () => {
  const cli = read('docs/cli/trust-reference.md'), piv = read('docs/security/hardware-keys/yubikey-piv.md');
  expect(cli).not.toContain('Process, plugin and hardware remain unavailable');
  expect(piv).not.toMatch(/qualification commands to your normal home/);
  for (const text of [cli, piv, guide]) expect(text).toMatch(/File keys|file keys/);
  expect(guide).toContain('XDG_RUNTIME_DIR'); expect(guide).toContain('PIV_QUALIFICATION_WOULD_INVALIDATE');
  expect(guide).toContain('`invalidate`');
});
it('root-signing example refuses non-TTY and GetPassWarning without echo fallback', () => {
  const script = guide.match(/```python\n(# Slot 9a[\s\S]*?)\n```/)![1];
  const prefix = script.slice(0, script.indexOf('from cryptography'));
  const noTty = spawnSync('/usr/bin/python3', ['-I', '-c', prefix], { encoding: 'utf8', timeout: 5000 });
  expect(noTty.status).not.toBe(0); expect(noTty.stderr).toContain('foreground TTY');
  const warning = spawnSync('/usr/bin/python3', ['-I', '-c', 'import sys\nsys.stdin.isatty = lambda: True\nsys.stderr.isatty = lambda: True\n'
    + prefix + '\nwarnings.warn("echo refused", getpass.GetPassWarning)'], { encoding: 'utf8', timeout: 5000 });
  expect(warning.status).not.toBe(0); expect(warning.stderr).toContain('GetPassWarning');
  expect(script).toMatch(/if not pin:\n\s+sys.exit/);
  expect(script).toContain('SLOT.AUTHENTICATION'); expect(script).toContain('--root-slot 9a');
  const commands = guide.slice(guide.indexOf('In the second terminal'), guide.indexOf('Enter the PIN at the prompt'));
  expect(commands).toContain('PIV_RUN='); expect(commands).toContain('"$PIV_RUN/root-body.bin"');
  expect(commands).not.toMatch(/\$PIV_EVIDENCE|run-\*/);
});
it('the expected-registry-digest instructions point at inspect which exposes its digest in both formats', () => {
  expect(guide).toContain('current\nregistry digest from inspect');
  expect(read('src/effects/host-registry/status.ts')).toContain('result.registryDigest = diagnostic?.digest ?? null');
  expect(read('src/cli/handlers/effect-registry.ts')).toContain('Registry digest:');
  expect(JSON.parse(read('schemas/effects/HostKeyRegistry.v1.schema.json')).$defs.output.properties.registryDigest).toBeDefined();
});
it('D4 documents coherent refused-adoption recovery and conservative crashed-lease handling', () => {
  for (const phrase of ['as one group', 'including `.git/HEAD`', '`cleanup.json`',
    'original workspace and evidence directory', 'retry reuses that key',
    'owner proven dead on this host', '`PIV_WORKSPACE_BUSY`', 'do not delete a lease']) expect(guide).toContain(phrase);
});
