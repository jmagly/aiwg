// Public capability is measured without PIN or a signature.
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createPublicKey } from 'node:crypto';
import { pinnedToolchain } from './qualification-toolchain.mjs';
import { hash } from './qualification-evidence.mjs';
export async function preflight(ctx) {
  const { options, report, dependencies, execute } = ctx;
  const pins = dependencies.account ? null : await pinnedToolchain(ctx);
  ctx.ykman = pins?.ykman ?? '/usr/bin/ykman';
  ctx.vendor = argv => pins ? execute(pins.python, ['-I', '-B', pins.ykman, ...argv]) : execute(ctx.ykman, argv);
    const serial = options['device-serial'];
    const info = ctx.vendor(['--device', serial, 'info']);
    if (info.status !== 0) return { status: 'blocked', reason: 'DEVICE_MISSING', exitCode: info.status,
      argv: ['ykman', '--device', '[public-device]', 'info'] };
    const firmware = /^Firmware version:\s*([0-9]+\.[0-9]+\.[0-9]+)\s*$/m.exec(info.stdout)?.[1];
    if (!firmware || !/^Device type:\s*YubiKey 5[^\r\n]*$/m.test(info.stdout)) return { status: 'blocked', reason: 'DEVICE_METADATA_UNSUPPORTED' };
    // Measure the actual preprovisioned slot; never infer Ed25519 from a firmware threshold.
    // ykman 5.x prints "PIN required for use" / "Touch required for use"; older releases said "policy".
    for (const [slot, algorithm] of [[options['root-slot'], 'ECCP256'], [options['approval-slot'], 'ED25519']]) {
      const metadata = ctx.vendor(['--device', serial, 'piv', 'keys', 'info', slot]);
      if (metadata.status !== 0) return { status: 'blocked', reason: 'SLOT_METADATA_UNAVAILABLE' };
      if (!new RegExp(`^(?:Algorithm|Key type):\\s*${algorithm}\\s*$`, 'mi').test(metadata.stdout)
        || !/^PIN (?:policy|required for use):\s*ALWAYS\s*$/mi.test(metadata.stdout)
        || !/^Touch (?:policy|required for use):\s*ALWAYS\s*$/mi.test(metadata.stdout)) return { status: 'blocked', reason: 'ALGORITHM_OR_POLICY_MISMATCH' };
    }
    const module = pins?.module ?? (dependencies.module ?? (() => {
      for (const path of ['/usr/lib/x86_64-linux-gnu/libykcs11.so', '/usr/lib64/libykcs11.so', '/usr/lib/libykcs11.so']) {
        try { return realpathSync(path); } catch { /* Try the next vendor location, never OpenSC. */ }
      }
    }))();
    if (!module) return { status: 'blocked', reason: 'VENDOR_MODULE_MISSING' };
    const measured = execute(pins?.python ?? '/usr/bin/python3', ['-I', '-B', '-S', pins?.helper ?? fileURLToPath(new URL('piv-signer.py', import.meta.url)), '--probe', module, ctx.ykman, serial, options['approval-slot']]);
    if (measured.status !== 0) return { status: 'blocked', reason: 'RAW_ED25519_CAPABILITY_UNAVAILABLE', exitCode: measured.status };
    const descriptor = JSON.parse(measured.stdout);
    if (descriptor.algorithm !== 'ed25519' || descriptor.pinPolicy !== 'always' || descriptor.touchPolicy !== 'always'
      || !/^[A-Za-z0-9+/]{59}=$/.test(descriptor.publicKey)) return { status: 'blocked', reason: 'CAPABILITY_RESULT_INVALID' };
    const key = createPublicKey({ key: Buffer.from(descriptor.publicKey, 'base64'), format: 'der', type: 'spki' });
    if (key.asymmetricKeyType !== 'ed25519' || key.export({ format: 'der', type: 'spki' }).toString('base64') !== descriptor.publicKey) return { status: 'blocked', reason: 'CAPABILITY_RESULT_INVALID' };
    ctx.measured = descriptor; ctx.modulePath = module;
    report.device = { serial, slot: options['approval-slot'], model: 'YubiKey 5', firmware, algorithm: 'ed25519',
      pinPolicy: 'always', touchPolicy: 'always', capability: 'measured' };
    report.digests.spki = hash(Buffer.from(descriptor.publicKey, 'base64'));
    return { status: 'passed', reason: 'PUBLIC_CAPABILITY_MEASURED', exitCode: 0 };
}
