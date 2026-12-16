// Subprocess probe for explicit account isolation and unchanged process contracts.
if (process.argv[2] === 'streams') {
  process.stdout.write('stdout bytes\n'); process.stderr.write('stderr bytes\n'); process.exit(17);
} else if (process.argv[2] === 'signal') {
  process.stdout.write('ready\n'); setInterval(() => {}, 1000);
} else {
  const { accountPaths } = await import('../../../dist/src/effects/host-registry/files.mjs');
  const { readJevRegistry } = await import('../../../dist/src/effects/host-registry/store.mjs');
  const { runtime } = await import('../../../dist/src/effects/host-registry/runtime.mjs');
  const { accountContext } = await import('../../../src/effects/host-registry/account-context.mjs');
  // Any accidental real-account resolution is a test failure before it can read a registry.
  runtime.account = () => { throw new Error('Real OS account lookup forbidden in launcher probe'); };
  console.log(JSON.stringify({ home: accountContext().home, registry: accountPaths().registry,
    absent: await readJevRegistry(), args: process.argv.slice(2) }));
}
