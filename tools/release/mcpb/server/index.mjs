import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { access } from 'node:fs/promises';

// Reuse the installed server and dependencies; never download or persist configuration.
async function main() {
  const root = process.env.AIWG_ROOT;
  if (!root || !isAbsolute(root)) throw new Error('Select an absolute AIWG installation directory.');
  const entry = join(root, 'src', 'mcp', 'server.mjs');
  await access(entry);
  const { startServer } = await import(pathToFileURL(entry).href);
  await startServer();
}

main().catch(() => {
  console.error('[AIWG MCPB] Unable to start. Select an installed AIWG package with runtime dependencies and Node >=24.');
  process.exitCode = 1;
});
