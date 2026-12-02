import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadGatePackFile } from '../gates/discovery.js';
import type { GatePack } from '../gates/types.js';

/** Same source/copy lookup as gate schemas; never reads provider settings or project overrides. */
export function loadDecisionGatePack(name: string): GatePack {
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error('invalid decision gate pack name');
  const suffix = `agentic/code/addons/decision-engine/gate-packs/${name}.gatepack.json`;
  const path = [new URL(`../../${suffix}`, import.meta.url), new URL(`../../../${suffix}`, import.meta.url)]
    .map(url => fileURLToPath(url)).find(existsSync);
  if (!path) throw new Error(`shipped decision gate pack unavailable: ${name}`);
  return loadGatePackFile(path);
}
