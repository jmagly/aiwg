// Registration checks each tool using the closure rules of its execution lane.
import { basename } from 'node:path';
import { assertProcessSignerTool } from '../process-signer-tool.js';
import { assertNativeTool } from './native-tool.js';
import type { HostTool } from './schema-types.js';

export function assertRegistrationTool(tool: HostTool): void {
  const name = basename(tool.path);
  if (['op', 'bw', 'systemd-creds'].includes(name)) assertNativeTool(tool, 'source');
  else if (['/usr/bin/secret-tool', '/usr/bin/security'].includes(tool.path)) assertNativeTool(tool);
  else assertProcessSignerTool(tool, '/', !/^libykcs11\.so(?:\.[0-9]+)*$/.test(name));
}
