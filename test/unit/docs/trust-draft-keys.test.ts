// Execute the documented spare-key draft examples against isolated registered public metadata.
import { createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { authoringFixture, type AuthoringFixture } from '../../fixtures/effects/authorization-trust-authoring.js';
import { testKey } from '../effects/helpers.js';
import { parseDraft } from '../../../src/security/trust-authoring.js';
import { trustAuthoringUsage } from '../../../src/cli/handlers/trust-authoring.js';

let h: AuthoringFixture;
beforeEach(() => {
  h = authoringFixture();
  const primary = h.registry.providers[0];
  h.registry.providers.push({ ...primary, id: 'approval-primary' }, { ...primary, id: 'approval-spare',
    publicSpkiDer: createPublicKey(testKey('spare-docs')).export({ format: 'der', type: 'spki' }).toString('base64') });
  h.save();
});
afterEach(() => h.cleanup());

it.each(['docs/cli/trust-reference.md', 'docs/security/hardware-keys/index.md', 'docs/security/hardware-keys/yubikey-piv.md'])(
  'runs the multi-key example in %s without prompts or private inputs', async path => {
    const doc = readFileSync(path, 'utf8');
    const example = [...doc.matchAll(/```bash\n([\s\S]*?)```/g)].map(match => match[1])
      .find(command => command.includes('--delegation-key'));
    expect(example).toBeDefined();
    const argv = example!.replace(/\\\n/g, ' ').trim().split(/\s+/);
    expect(argv.slice(0, 5)).toEqual(['aiwg', 'verify', 'trust', 'draft', 'init']);
    const replacements: Record<string, string> = { '--out': h.file('documented.json'), '--root-key': `offline=${h.file('root.pub')}`,
      '--role-file': h.file('role.yaml') };
    for (const [flag, value] of Object.entries(replacements)) argv[argv.indexOf(flag) + 1] = value;
    const { response } = await h.run(argv.slice(2));
    expect(response.exitCode, response.message).toBe(0);
    const draft = parseDraft(readFileSync(h.file('documented.json')));
    expect(draft.signed.delegations).toHaveLength(1);
    expect(draft.signed.delegations[0]).toMatchObject({ keyIds: ['primary', 'spare'], threshold: 1 });
    for (const flag of ['--delegation-key', '--admin-delegation-key']) expect(trustAuthoringUsage()).toContain(`${flag} ID=PROVIDER`);
  });
