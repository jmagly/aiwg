// Private synchronous compatibility transport, not a grant-creation surface.
import fs from 'node:fs';
try {
  const { authorizeHookInstallation } = await import(process.argv[2]);
  const request = JSON.parse(fs.readFileSync(0, 'utf8'));
  for (const write of request.writes) {
    if (write.content?.type === 'Buffer') write.content = Buffer.from(write.content.data);
  }
  await authorizeHookInstallation(request.project, request.operation, request.writes, request.options, request.inputs);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
