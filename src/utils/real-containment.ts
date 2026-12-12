/** Resolve path containment through aliases and missing descendants. */
import path from 'node:path';
import { realpath } from 'node:fs/promises';

/** Canonical containment shared by launch metadata and saved-plan authority. */
const beneath = (root: string, filename: string): boolean => {
  const r = path.relative(root, filename);
  return r !== '..' && !r.startsWith(`..${path.sep}`) && !path.isAbsolute(r);
};
async function resolveRealish(target: string): Promise<string> {
  const missing: string[] = [];
  for (let ancestor = target; ;) {
    try {
      return path.join(await realpath(ancestor), ...missing);
    } catch (error: any) { if (error.code !== 'ENOENT') throw error; }
    const parent = path.dirname(ancestor);
    if (parent === ancestor) return target;
    missing.unshift(path.basename(ancestor));
    ancestor = parent;
  }
}
export async function realBeneath(root: string, filename: string): Promise<boolean> {
  const [realRoot, realFilename] = await Promise.all([resolveRealish(root), resolveRealish(filename)]);
  return beneath(realRoot, realFilename);
}
