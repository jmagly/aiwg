// Internal OS/FS unit seam; never populated from argv, configuration, environment or MCP.
import os from 'node:os';
import * as fs from 'node:fs';
import { boundedSpawnSync } from '../../process/bounded-child-process.mjs';
export const runtime = {
  account: () => os.userInfo(),
  accountContext: undefined,
  approvalAnchor: { path: '/etc/aiwg/human-approvers.json', uid: 0 },
  hostname: () => os.hostname(),
  pid: () => process.pid,
  probeProcess: pid => process.kill(pid, 0),
  uid: () => process.getuid?.(),
  euid: () => process.geteuid?.(),
  platform: () => process.platform,
  fs,
  execArgv: () => process.execArgv,
  volume: undefined,
  exec: (file, args, options) => {
    const result = boundedSpawnSync(file, args, 'quick', { timeout: 5000, maxBuffer: 1024 * 1024, ...options });
    if (result.error || result.status !== 0 || result.stderr?.length) throw new Error('Pinned OS helper failed');
    return result.stdout;
  },
};
