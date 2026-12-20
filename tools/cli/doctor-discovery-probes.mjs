// Run bounded discovery self-probes concurrently and retain their input order.
import { spawn } from 'node:child_process';
import { importImpl } from '../_resolve-impl.mjs';

const { helperEnvironment, DEPLOYMENT_HELPER_ENV_ALLOWLIST } = await importImpl(import.meta.url, 'process/cli-command.mjs');
const { probeNotOnPathDetail } = await importImpl(import.meta.url, 'process/aiwg-probe-command.mjs');
const { signalChild } = await importImpl(import.meta.url, 'process/signal-child.mjs');

function probeCommand(probe, aiwgProbe, { timeoutMs, maxBuffer }) {
  return new Promise((resolve) => {
    let child;
    let deadline;
    let settled = false;
    let stdout = '';
    let stderr = '';
    const finish = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      if (r.error || r.status !== 0) {
        const notOnPath = Boolean(r.error)
          && r.error.code === 'ENOENT'
          && aiwgProbe.via === 'path';
        const detail = notOnPath
          ? probeNotOnPathDetail()
          : r.error
            ? `spawn failed: ${r.error.code || r.error.message}`
            : `exit=${r.status ?? '?'} ${(stderr || '').trim().split('\n')[0] || 'no stderr'}`;
        resolve({ ok: false, detail, notOnPath });
        return;
      }
      try {
        if (probe.expectStdout && !stdout.includes(probe.expectStdout)) {
          resolve({ ok: false, detail: `stdout missing expected marker '${probe.expectStdout}'` });
          return;
        }
        if (probe.validateStdout) {
          const validation = probe.validateStdout(stdout);
          if (validation !== true) {
            resolve({ ok: false, detail: validation });
            return;
          }
        }
        resolve({ ok: true });
      } catch (error) {
        resolve({ ok: false, detail: error.message });
      }
    };
    const stop = (code) => {
      // Settle independently of close: a descendant may keep the pipes open.
      finish({ error: { code } });
      try { signalChild(child, 'SIGKILL'); } catch { /* Already gone. */ }
      child.stdout?.destroy();
      child.stderr?.destroy();
      child.unref();
    };
    try {
      child = spawn(aiwgProbe.file, [...aiwgProbe.prefix, ...probe.args], {
        env: helperEnvironment(process.env, DEPLOYMENT_HELPER_ENV_ALLOWLIST),
        stdio: ['ignore', 'pipe', 'pipe'],
        // Node executables and launcher paths may contain spaces (#437).
        shell: process.platform === 'win32' && !['entrypoint', 'package'].includes(aiwgProbe.via),
      });
      deadline = setTimeout(() => stop('ETIMEDOUT'), timeoutMs);
      for (const [name, stream] of [['stdout', child.stdout], ['stderr', child.stderr]]) {
        stream.setEncoding('utf-8');
        let bytes = 0;
        stream.on('data', (chunk) => {
          if (settled) return;
          bytes += Buffer.byteLength(chunk, 'utf-8');
          if (bytes > maxBuffer) {
            stop('ENOBUFS');
            return;
          }
          if (name === 'stdout') stdout += chunk;
          else stderr += chunk;
        });
        stream.on('error', (error) => { if (!settled) stop(error.code || error.message); });
      }
      child.once('error', (error) => finish({ error }));
      child.once('close', (status) => finish({ status }));
    } catch (error) {
      settled = true;
      clearTimeout(deadline);
      resolve({ ok: false, detail: error.message });
    }
  });
}

export function runDiscoveryProbes(probes, aiwgProbe, { timeoutMs = 30_000, maxBuffer = 1024 * 1024 } = {}) {
  return Promise.all(probes.map((probe) => probeCommand(probe, aiwgProbe, { timeoutMs, maxBuffer })));
}
