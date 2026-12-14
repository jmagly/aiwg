// Shared host parsing for role workers and ordinary-session authorization hooks.
import { relative, resolve } from 'node:path';

export interface PreToolEvent {
  hook_event_name?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  cwd?: string;
}
export const fileTools = ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'apply_patch'];
export function toolFileTarget(cwd: string, tool: string, input: Record<string, unknown>, patchPaths?: string[]) {
  const search = tool === 'Grep' || tool === 'Glob';
  const inputPath = patchPaths?.[0] ?? input[search ? 'path' : 'file_path'] ?? (search ? cwd : undefined);
  if (typeof inputPath !== 'string' || !inputPath || inputPath.includes('\0')) return null;
  const target = resolve(cwd, inputPath), path = relative(cwd, target);
  const paths = patchPaths?.map(file => relative(cwd, resolve(cwd, file))) ?? [path];
  return { search, target, path, paths };
}
