// Assert the sandbox's complete static filesystem and exact environment allowlist without reading secrets.
export function assertSandboxCleanliness(assert, fs, env, roots = ['/package', '/workspace', '/fixture-home', '/']) {
  assert(!Object.keys(env).some(key => /token|secret|password|credential|(?:^|_)auth(?:_|$)|(?:^|_)(?:api|private|access|signing)_?key(?:_|$)/i.test(key)), 'credential-shaped environment key');
  assert.deepEqual({ ...env }, { PATH: '/usr/bin', LC_ALL: 'C', PWD: '/workspace' }, 'environment allowlist mismatch');
  const visited = new Set();
  function walk(path) {
    // proc contains only kernel views of this private PID namespace; its root/cwd/fd
    // aliases lead back to these same mounts, pipes and the running probe itself.
    const resolved = fs.realpathSync(path);
    if (resolved === '/proc' || resolved.startsWith('/proc/') || visited.has(resolved)) return;
    const parts = path.split('/');
    assert(!parts.includes('.git') && !resolved.split('/').includes('.git'), 'repository metadata reachable');
    for (const name of [path, resolved]) {
      assert(!/(?:^|\/)\.(?:npmrc|ssh|gnupg|aws|netrc)(?:\/|$)|(?:^|\/)\.config\/gh(?:\/|$)|(?:^|\/)\.docker\/config\.json(?:\/|$)/.test(name), 'credential path reachable');
    }
    visited.add(resolved);
    if (fs.statSync(path).isDirectory()) {
      for (const name of fs.readdirSync(path)) {
        const child = path.replace(/\/$/, '') + '/' + name;
        // Check forbidden names even on dangling symlinks; never open their contents.
        assert(name !== '.git', 'repository metadata reachable');
        assert(!/^\.(?:npmrc|ssh|gnupg|aws|netrc)$/.test(name) &&
          !(name === 'gh' && path.endsWith('/.config')) &&
          !(name === 'config.json' && path.endsWith('/.docker')), 'credential path reachable');
        try { walk(child); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
    }
  }
  for (const root of roots) walk(root);
  return { environmentCleared: true, noRepositoryMetadata: true, noCredentials: true };
}
