#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { satisfies } from 'semver';
import { importImpl } from '../_resolve-impl.mjs';

if (process.env.AIWG_ANTIGRAVITY_LIVE_SMOKE !== '1') {
  console.error('Refusing live Antigravity smoke: set AIWG_ANTIGRAVITY_LIVE_SMOKE=1 after explicit authorization.');
  process.exit(2);
}

const version = execFileSync('agy', ['--version'], { encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL' }).trim();
const { ANTIGRAVITY_SUPPORTED_VERSIONS } = await importImpl(import.meta.url, 'models/antigravity-worker-model.js');
if (version !== '1.1.26' && !ANTIGRAVITY_SUPPORTED_VERSIONS.some(range => satisfies(version, range))) {
  throw new Error(`Expected Antigravity CLI 1.1.26 or ${ANTIGRAVITY_SUPPORTED_VERSIONS}, received ${version}`);
}
console.log(JSON.stringify({ provider: 'antigravity', binary: 'agy', version, check: 'version-only', authenticatedCall: false }));
