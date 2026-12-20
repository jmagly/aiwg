// Pin only the native executable's path, owner, mode and digest before existing-item reads.
import { dirname } from 'node:path';
import { runtime } from './runtime.mjs';
import { digest } from './files.mjs';
import { canonicalJson } from '../../security/artifact-trust.js';
import type { HostTool } from './schema-types.js';
function toolBytes(path: string): Buffer {
  const fs = runtime.fs, actual = fs.realpathSync(path);
  for (let parent = actual; ; parent = dirname(parent)) {
    const st = fs.lstatSync(parent);
    if (st.uid !== 0 || st.mode & 0o022 || st.isSymbolicLink()) throw new Error('NATIVE_TOOL_UNSAFE');
    if (parent === dirname(parent)) break;
  }
  const before = fs.statSync(actual);
  if (!before.isFile() || before.size > 32 * 1024 * 1024) throw new Error('NATIVE_TOOL_UNSAFE');
  const bytes = fs.readFileSync(actual), after = fs.statSync(actual);
  if (before.ino !== after.ino || before.dev !== after.dev || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) throw new Error('NATIVE_TOOL_CHANGED');
  return bytes;
}
export function nativeTool(): HostTool {
  const platform = runtime.platform();
  const path = platform === 'linux' ? '/usr/bin/secret-tool' : platform === 'darwin' ? '/usr/bin/security' : '';
  if (!path) throw new Error('NATIVE_SIGNING_PLATFORM_UNSUPPORTED');
  const bytes = toolBytes(path), stat = runtime.fs.statSync(path);
  return { id: platform === 'linux' ? 'os-secret-tool' : 'os-keychain', path, digest: digest(bytes),
    version: 'os-native-v2', ownerUid: stat.uid, mode: stat.mode & 0o7777, dependencies: [] };
}

export function assertNativeTool(tool: HostTool, profile: 'os-native' | 'source' = 'os-native'): void {
  if (profile === 'source') {
    for (const entry of [tool, ...tool.dependencies]) {
      if (runtime.fs.realpathSync(entry.path) !== entry.path || digest(toolBytes(entry.path)) !== entry.digest) throw new Error('NATIVE_TOOL_CLOSURE_CHANGED');
    }
    const stat = runtime.fs.statSync(tool.path);
    if (!(stat.mode & 0o111) || tool.ownerUid !== undefined && tool.ownerUid !== stat.uid
      || tool.mode !== undefined && tool.mode !== (stat.mode & 0o7777)) throw new Error('NATIVE_TOOL_CLOSURE_CHANGED');
    return;
  }
  const actual = nativeTool();
  if (canonicalJson(actual) !== canonicalJson(tool)) throw new Error('NATIVE_TOOL_CLOSURE_CHANGED: REPIN_REQUIRED. Run aiwg effect keys rebind --repin-tool');
}
