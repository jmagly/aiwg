#!/usr/bin/env node
/**
 * Prove that already-published releases can update to a packed release candidate.
 *
 *   node tools/release/upgrade-smoke.mjs --tarball aiwg-X.tgz --from 2026.12.3 [--from ...]
 *
 * An installed release runs its own old updater, so fixing the updater here is
 * not enough: each old CLI must be able to finish against the new package. This
 * serves the tarball as `latest` from a loopback registry, installs each old
 * version in a throwaway home, and runs its `refresh` and `update`. Needs network
 * access to registry.npmjs.org. Runs by hand before a release, never in CI.
 */
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const UPSTREAM = 'https://registry.npmjs.org';
const values = flag => process.argv.flatMap((arg, i) => arg === flag ? [process.argv[i + 1]] : []);
const [tarball] = values('--tarball');
const from = values('--from');
if (!tarball || !from.length) { console.error('Usage: upgrade-smoke.mjs --tarball <file> --from <version> [--from <version>]'); process.exit(2); }

const bytes = fs.readFileSync(tarball);
const manifest = JSON.parse(execFileSync('tar', ['-xzOf', path.resolve(tarball), 'package/package.json'], { encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL' }));

// npm need not sit beside this node binary.
const npmDir = path.dirname(execFileSync('sh', ['-c', 'command -v npm'], { encoding: 'utf8', timeout: 10_000, killSignal: 'SIGKILL' }).trim());

async function startRegistry() {
  const packument = await (await fetch(`${UPSTREAM}/aiwg`)).json();
  const server = http.createServer((request, response) => {
    const route = decodeURIComponent(request.url.split('?')[0]);
    if (route === '/candidate.tgz') return response.end(bytes);
    if (route === '/aiwg' || /^\/aiwg\/[^/]+$/.test(route) || route.startsWith('/-/package/aiwg/')) {
      const origin = `http://127.0.0.1:${server.address().port}`;
      const candidate = { ...manifest, _id: `aiwg@${manifest.version}`, dist: {
        tarball: `${origin}/candidate.tgz`,
        integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}`,
        shasum: createHash('sha1').update(bytes).digest('hex') } };
      const full = { ...packument, versions: { ...packument.versions, [manifest.version]: candidate },
        'dist-tags': { ...packument['dist-tags'], latest: manifest.version },
        time: { ...packument.time, [manifest.version]: new Date(Date.now() - 30 * 864e5).toISOString() } };
      const version = route.split('/')[2];
      const body = route.startsWith('/-/') ? full['dist-tags'] : version ? full.versions[full['dist-tags'][version] ?? version] : full;
      response.setHeader('content-type', 'application/json');
      response.statusCode = body ? 200 : 404;
      return response.end(JSON.stringify(body ?? {}));
    }
    response.writeHead(302, { location: `${UPSTREAM}${request.url}` }).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server;
}

function run(command, args, env, cwd) {
  return new Promise(resolve => {
    const child = spawn(command, args, { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
    child.on('close', code => resolve({ code, output }));
    child.on('error', error => resolve({ code: 1, output: String(error) }));
  });
}

const server = await startRegistry();
const registry = `http://127.0.0.1:${server.address().port}/`;
let failed = 0;
for (const version of from) for (const command of ['refresh', 'update']) for (const bundle of ['sdlc', 'all']) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-upgrade-'));
  const project = path.join(root, 'project');
  for (const dir of ['home', 'project', 'prefix']) fs.mkdirSync(path.join(root, dir));
  // A minimal environment: no provider markers, credentials or AIWG_* settings from the caller.
  const env = { HOME: path.join(root, 'home'), PATH: [path.join(root, 'prefix/bin'), npmDir, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter),
    TMPDIR: os.tmpdir(), npm_config_prefix: path.join(root, 'prefix'), npm_config_cache: path.join(root, 'cache'), npm_config_registry: registry };
  const installed = () => JSON.parse(fs.readFileSync(path.join(root, 'prefix/lib/node_modules/aiwg/package.json'), 'utf8')).version;
  const label = `${version} ${command} (${bundle})`;
  const problems = [];
  const setup = [['npm', ['install', '--global', `aiwg@${version}`, '--loglevel=error']], ['git', ['init', '-q', '.']],
    ['aiwg', ['use', bundle, '--provider', 'claude']]];
  for (const [bin, args] of setup) {
    const result = await run(bin, args, env, project);
    if (result.code) { problems.push(`setup ${bin} ${args[0]} exited ${result.code}: ${result.output.slice(-400)}`); break; }
  }
  if (!problems.length) {
    const update = await run('aiwg', [command, '--provider', 'claude'], env, project);
    fs.writeFileSync(path.join(root, 'update.log'), update.output);
    if (update.code) problems.push(`${command} exited ${update.code}`);
    if (installed() !== manifest.version) problems.push(`package is ${installed()}`);
    if (/does not provide an export|ERR_MODULE|Cannot find module/.test(update.output)) problems.push('module error in output');
    const config = JSON.parse(fs.readFileSync(path.join(project, '.aiwg/aiwg.config'), 'utf8'));
    const stale = Object.entries(config.installed ?? {}).filter(([, entry]) => entry.version && entry.version !== manifest.version).map(([id]) => id);
    if (stale.length) problems.push(`still recorded at an older version: ${stale.join(', ')}`);
    const again = await run('aiwg', ['refresh', '--skip-update', '--dry-run', '--provider', 'claude'], env, project);
    if (again.code) problems.push(`new CLI dry run exited ${again.code}`);
  }
  if (problems.length) { failed += 1; console.log(`FAIL ${label}: ${problems.join('; ')} (kept ${root})`); }
  else { console.log(`PASS ${label} -> ${manifest.version}`); fs.rmSync(root, { recursive: true, force: true }); }
}
server.close();
server.closeAllConnections?.();
process.exitCode = failed ? 1 : 0;
