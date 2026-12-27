// Full operator-driver fixture with real host transactions/native tool, a fake PIV child and isolated public roots.
import { closeSync, copyFileSync, chmodSync, mkdirSync, openSync, readFileSync, writeFileSync, unlinkSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { generateKeyPairSync, sign } from 'node:crypto';
import { vi } from 'vitest';
import { treeBytes } from './authorization-trust-authoring.js';
import { testKey } from '../../unit/effects/helpers.js';
import { staticKeyProvider } from '../../../src/effects/keys.js';
import { initLedgerKeyring, openEffectLedger } from '../../../src/effects/ledger.js';
import { authoringFixture } from './authorization-trust-authoring.js';
import { processFixture, fileDigest } from '../../unit/effects/process-signer-helpers.js';
import { hardwareBootstrapOS } from '../../../src/effects/host-registry/hardware-bootstrap.js';
import { writerInventoryOS } from '../../../src/effects/host-registry/writer-inventory.js';
export async function pivQualificationFixture(state: { args: string[] }, options: { fail?: string; wrongPin?: boolean; pkcs11?: boolean; toolRecords?: boolean; noRegistry?: boolean; securityAbsent?: boolean } = {}) {
  const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const h = authoringFixture(ec.privateKey), f = processFixture();
  vi.stubEnv('AIWG_RESOLVE_IMPL_FROM', 'src'); vi.stubEnv('AIWG_CONFIG', join(h.home, '.config/aiwg'));
  vi.spyOn(hardwareBootstrapOS, 'qualificationAccount').mockImplementation(() => {});
  const pids = writerInventoryOS.pids; writerInventoryOS.pids = () => [];
  const wrapper = join(dirname(f.fixture), 'piv-signer.mjs'); copyFileSync('test/fixtures/effects/piv-signer.mjs', wrapper); chmodSync(wrapper, 0o600);
  f.tool.dependencies.push({ path: wrapper, digest: fileDigest(wrapper) });
  const protocolShim = join(f.directory, 'pkcs11-protocol-shim.py'), helperDirectory = join(f.directory, 'piv');
  const helperPath = join(helperDirectory, 'piv-signer.py');
  if (options.pkcs11) mkdirSync(helperDirectory, { mode: 0o700 });
  if (options.pkcs11) {
    copyFileSync('test/fixtures/effects/pkcs11-protocol-shim.py', protocolShim); chmodSync(protocolShim, 0o600);
    const statePath = join(f.directory, 'pkcs11-state.py');
    copyFileSync('test/fixtures/effects/pkcs11-state.py', statePath); chmodSync(statePath, 0o600);
    f.tool.dependencies.push({ path: statePath, digest: fileDigest(statePath) });
  }
  const setMode = (mode: string) => { state.args = options.pkcs11 ? ['-I', '-B', protocolShim, helperPath, f.directory, mode] : [wrapper, mode, f.directory]; };
  setMode('good');
  if (options.pkcs11) {
    const { realpathSync, statSync } = await import('node:fs');
    const executable = realpathSync('/usr/bin/python3'), st = statSync(executable);
    Object.assign(f.tool, { path: executable, digest: fileDigest(executable), ownerUid: st.uid, mode: st.mode & 0o7777 });
    f.tool.dependencies.push({ path: protocolShim, digest: fileDigest(protocolShim) });
    for (const name of ['piv-signer.py', 'piv-pkcs11.py', 'piv-terminal.py']) {
      const path = join(helperDirectory, name); copyFileSync(join('tools/security/piv', name), path); chmodSync(path, 0o600);
      f.tool.dependencies.push({ path, digest: fileDigest(path) });
    }
  }
  // Keep another enrolled project intact while the run bootstraps its own empty workspace.
  const routine = h.registry.providers[0]; if (routine.kind !== 'file') throw new Error('fixture');
  writeFileSync(routine.path, testKey('a').export({ format: 'der', type: 'pkcs8' }).toString('base64'), { mode: 0o600 });
  await initLedgerKeyring(openEffectLedger({ projectDir: h.workspace, scope: { tenant: 'local', project: 'effects-project', subsystem: 'custom' },
    writer: 'cli', keyProvider: staticKeyProvider(testKey('a')) }));
  const otherProject = structuredClone(h.registry.projects[0]), otherBytes = treeBytes(h.workspace);
  const qualificationWorkspace = join(h.home, 'qualification-workspace'); mkdirSync(qualificationWorkspace, { mode: 0o700 });
  const toolRecords = options.toolRecords || options.noRegistry || options.securityAbsent;
  h.registry.tools = toolRecords ? [] : [f.tool]; h.save();
  if (toolRecords) writeFileSync(join(h.staging, 'python-tool.json'), JSON.stringify(f.tool), { mode: 0o600 });
  if (options.noRegistry || options.securityAbsent) { unlinkSync(h.registryFile); h.registry.providers = []; h.registry.projects = []; }
  if (options.securityAbsent) rmSync(h.security, { recursive: true });
  const approval = f.record().publicSpkiDer;
  const operatorEvents: string[] = [];
  const interaction = { confirm: async (display: string, expected: string) => {
    operatorEvents.push(expected);
    if (expected === 'signature-ready' && options.fail === 'root') throw new Error('OPERATOR_CONSENT_DECLINED');
    if (expected === 'signature-ready') {
      const path = /Save ONLY the public DER signature as (.+) \(0600\)/.exec(display)![1];
      const body = readFileSync(join(dirname(path), 'root-body.bin'));
      writeFileSync(path, sign('sha256', body, ec.privateKey), { mode: 0o600 });
    }
    const modes: Record<string, string> = { cancel: 'CANCELLED', remove: 'DEVICE_MISSING', deadline: 'TIMEOUT', 'wrong-pin-once': 'PIN_INVALID' };
    if (modes[expected]) setMode(options.fail === expected ? 'good' : 'sign-error-' + modes[expected]);
    if (expected === 'continue') setMode('good');
    if (expected === 'boundary' && options.fail === 'boundary-vectors') setMode('wrong-signature');
    if (expected === 'accept-qualification' && options.fail === 'declined') throw new Error('OPERATOR_CONSENT_DECLINED');
    if (expected === 'accept-qualification' && options.fail === 'acceptance') throw new Error('SECRET_CANARY_PIN=76543210');
  }, prompt: async (label: string) => {
    if (label.endsWith('confirm or decline: ')) return options.fail === 'native-approval' ? 'decline' : 'confirm';
    return options.fail === 'counts' ? '0,0' : label.startsWith('Failure ') ? '1,0' : '1,1';
  } };
  const dependencies = { account: () => ({ uid: process.getuid(), homedir: h.home }), terminal: () => {}, interaction, module: () => f.tool.path,
    run: (_path: string, args: string[]) => {
      if (args.includes('--probe')) return { status: 0, stdout: JSON.stringify({ algorithm: 'ed25519', pinPolicy: 'always', touchPolicy: 'always', publicKey: approval }) };
      if (args.includes('export')) { writeFileSync(args.at(-1)!, ec.publicKey.export({ type: 'spki', format: 'pem' }), { mode: 0o600 }); return { status: 0, stdout: '' }; }
      if (args.includes('keys')) return { status: 0, stdout: `Algorithm: ${args.at(-1) === '9a' ? 'ECCP256' : 'ED25519'}\nPIN required for use:   ALWAYS\nTouch required for use: ALWAYS\n` };
      if (args.includes('piv')) return { status: 0, stdout: 'PIN tries remaining: 3/3\n' };
      return { status: options.fail === 'preflight' ? 1 : 0, stdout: 'Device type: YubiKey 5 NFC\nFirmware version: 5.7.1\n' };
    } };
  return { h, f, otherProject, otherBytes, operatorEvents, dependencies, options: { workspace: qualificationWorkspace, 'device-serial': '12345678', 'root-slot': '9a', 'approval-slot': '9c',
    'evidence-dir': h.staging, operator: 'synthetic operator', interactive: true, ...(options.wrongPin ? { 'test-wrong-pin-once': true } : {}) },
    setFailure(fail?: string) { options.fail = fail; },
    cleanup() { writerInventoryOS.pids = pids; f.cleanup(); h.cleanup(); } };
}
