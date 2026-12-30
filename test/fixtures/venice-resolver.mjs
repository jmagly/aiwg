// Use the CLI handler with synthetic installation evidence and a frozen clock.
import { fileURLToPath } from 'node:url';
const cwd = process.cwd();
process.chdir(fileURLToPath(new URL('../../', import.meta.url))); // conformance fixture lookup
const { fixture, reviewDriver } = await import('./venice-review.ts');
const { createModelsHandler } = await import('../../src/cli/handlers/models.ts');
const { ConfigLoader } = await import('../../src/models/config-loader.ts');
const [exit, command, ...args] = process.argv.slice(2);
if (command !== 'models' || args[0] !== 'resolve') throw new Error('Expected models resolve');
const f = fixture();
const loader = new ConfigLoader(cwd);
f.snapshot.models = await loader.load(f.snapshot.config.parallelism);
f.snapshot.modelDigests = loader.getInputDigests();
const handler = createModelsHandler({ now: () => f.request.now,
  load: async () => ({ snapshot: f.snapshot, drivers: { pi: reviewDriver(f, Number(exit)) } }) });
process.exitCode = (await handler.execute({ args, cwd })).exitCode;
