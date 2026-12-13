#!/usr/bin/env node
/**
 * Deploy Agents and Commands - entry point. The orchestrator is deploy-agents-core.mjs.
 *
 * `aiwg refresh` and `aiwg update` can replace the package while they run. The
 * CLI process then still holds the previous release's modules and loads this
 * file from the new one. New files linked against old cached ones fail, here
 * and in every later step. So when the caller is another release running an
 * update, the new release finishes the whole command and the old process ends.
 * Any other caller from another release gets its deployment in a fresh process.
 *
 * Keep this file free of static imports from the rest of AIWG: releases that
 * are already installed load it by this exact path, with `{ capture }` only.
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const entry = fileURLToPath(import.meta.url);
// Set on the process that takes over, so a takeover can never start another one.
const TAKEN_OVER = 'AIWG_UPDATE_TAKEN_OVER';

function installedRelease() {
  try { return JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version; }
  catch { return undefined; }
}

/** The CLI always passes `capture`; releases before 2026.12.5 pass no `release`. */
function calledByAnotherRelease(internal) {
  if (!('capture' in internal)) return false;
  const installed = installedRelease();
  return installed !== undefined && internal.release !== installed;
}

async function lockEnvironment() {
  // The calling process already holds this lock module; hand its lock to the child.
  const { importImpl } = await import('../_resolve-impl.mjs');
  const lock = await importImpl(import.meta.url, 'providers/deployment-lock.js');
  return { ...process.env, ...lock.providerDeploymentLockEnvironment?.() };
}

/** Finish an update started by another release. Never returns once the new release has taken over. */
async function finishUpdateInThisRelease() {
  if (process.env[TAKEN_OVER]) return;
  const { importImpl } = await import('../_resolve-impl.mjs');
  const { continuationForCli } = await importImpl(import.meta.url, 'cli/update-continuation.js');
  const args = continuationForCli(process.argv.slice(2));
  if (!args) return;
  const cli = fileURLToPath(new URL('../../bin/aiwg.mjs', import.meta.url));
  const env = { ...await lockEnvironment(), [TAKEN_OVER]: '1' };
  const code = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { stdio: 'inherit', env });
    child.once('error', reject);
    child.once('close', exit => resolve(exit ?? 1));
  });
  process.exit(code);
}

async function deployInFreshProcess(args) {
  const env = await lockEnvironment();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
    });
    // The caller may have replaced the global console to capture diagnostics.
    const output = { stdout: [], stderr: [] };
    child.stdout.on('data', chunk => output.stdout.push(chunk));
    child.stderr.on('data', chunk => output.stderr.push(chunk));
    child.once('error', reject);
    child.once('close', code => {
      const text = stream => Buffer.concat(output[stream]).toString('utf8').replace(/\n$/, '');
      if (text('stdout')) console.log(text('stdout'));
      if (text('stderr')) console.error(text('stderr'));
      resolve(code ?? 1);
    });
  });
}

export async function main(args = process.argv.slice(2), internal = {}) {
  if (calledByAnotherRelease(internal)) {
    await finishUpdateInThisRelease();
    return deployInFreshProcess(args);
  }
  const { main: deploy } = await import('./deploy-agents-core.mjs');
  return deploy(args, internal);
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : null;
if (invokedPath === entry) {
  try { process.exitCode = (await main()) ?? 0; }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
