#!/usr/bin/env node
// Synthetic Codex permission contract; no native sandbox, model or network calls.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
const args = process.argv.slice(2);
if (args.includes('--version')) console.log('codex-cli 0.163.0');
else if (args.join(' ') === 'debug models') console.log(JSON.stringify({ models: [{
  slug: 'synthetic-model', provider: 'synthetic-inference', visibility: 'listed',
  context_window: 32000, output_limit: 4096, supported_reasoning_levels: ['medium'],
}] }));
else {
  const socket = args.includes('features.network_proxy=true') && args.some(arg => arg.includes('unix_sockets={"/nix/var/nix/daemon-socket/socket"="allow"}'));
  const cache = args.includes('--add-dir') || args.some(arg => arg.startsWith('permissions.aiwg-nix-worker.filesystem='));
  // Model Linux's blocked daemon even with the safe socket profile enabled.
  if (args[0] === 'sandbox') {
    const command = args.at(-1);
    process.exit(command === 'true' || command.includes('flake metadata')
      || command.includes('store info') && existsSync('fixture-daemon-available') ? 0 : 71);
  }
  if (!args.includes('exec') || socket || !cache) process.exit(71);
  // Execute the fixture project's declared test path and preserve its exit code.
  process.exit(spawnSync('./fixture-prebuilt-test', ['fixture-test'], {
    env: process.env, stdio: 'inherit', timeout: 5000,
  }).status ?? 72);
}
