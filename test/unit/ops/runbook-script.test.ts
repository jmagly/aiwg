// Exercises runbook preparation in temporary directories without executing scripts.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseRunbookMarkers, prepareRunbookScript } from '../../../agentic/code/frameworks/ops-complete/tools/runbook-script.mjs';

const helper = resolve('agentic/code/frameworks/ops-complete/tools/runbook-script.mjs');
const sha = (source: string) => `sha256:${createHash('sha256').update(source).digest('hex')}`;
let directory: string;
let scripts: string;

function file(name: string, source = '') {
  const path = join(scripts, name);
  writeFileSync(path, source);
  return path;
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'ops-runbook-'));
  scripts = join(directory, 'scripts with spaces');
  mkdirSync(scripts);
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

describe('runbook script declarations', () => {
  it('preserves an unmarked script and uses the configured user', () => {
    const source = '#!/bin/bash\necho hello\n';
    const script = file('step.sh', source);
    expect(prepareRunbookScript(script, 'ubuntu')).toEqual({
      plan: { script: realpathSync(script), libraries: [], runAs: 'ubuntu', command: ['bash', '-s'], payloadDigest: sha(source) },
      payload: source,
    });
  });

  it('prepends multiple libraries in declaration order with newline separators', () => {
    const first = file('one.sh', 'one() { :; }');
    const second = file('two.sh', 'two() { :; }\n');
    const source = '#!/bin/bash\n# aiwg-requires: one.sh\n# aiwg-requires: two.sh\n# aiwg-run-as: root\none; two\n';
    const script = file('step.sh', source);
    const result = prepareRunbookScript(script, 'ubuntu');
    const payload = 'one() { :; }\ntwo() { :; }\n\n' + source;
    expect(result).toEqual({
      plan: {
        script: realpathSync(script),
        libraries: [
          { name: 'one.sh', path: realpathSync(first), digest: sha('one() { :; }') },
          { name: 'two.sh', path: realpathSync(second), digest: sha('two() { :; }\n') },
        ],
        runAs: 'root', command: ['sudo', '-n', 'bash', '-s'], payloadDigest: sha(payload),
      },
      payload,
    });
    writeFileSync(first, 'changed after planning');
    expect(result.payload).toBe(payload);
  });

  it('supports CRLF, blank lines, leading whitespace and repeated requirements', () => {
    file('lib-1_v2.sh', 'helper');
    const source = '\uFEFF#!/bin/bash\r\n\r\n  # aiwg-requires:\tlib-1_v2.sh  \r\n# aiwg-requires: lib-1_v2.sh\r\necho ok\r\n';
    expect(prepareRunbookScript(file('step.sh', source), 'operator').payload).toBe('helper\nhelper\n' + source);
  });

  it.each(['../lib.sh', '/tmp/lib.sh', 'nested/lib.sh', '..\\lib.sh', 'a b.sh', 'a.sh;id', 'a.txt', '', 'a.sh # comment'])('refuses invalid library name %j', value => {
    expect(() => prepareRunbookScript(file('step.sh', `# aiwg-requires: ${value}\n:`), 'ubuntu')).toThrow('Invalid aiwg-requires');
  });

  it('refuses a missing library even when earlier requirements exist', () => {
    file('good.sh');
    expect(() => prepareRunbookScript(file('step.sh', '# aiwg-requires: good.sh\n# aiwg-requires: missing.sh\n:'), 'ubuntu')).toThrow();
  });

  it('refuses a directory posing as a library', () => {
    mkdirSync(join(scripts, 'dir.sh'));
    expect(() => prepareRunbookScript(file('step.sh', '# aiwg-requires: dir.sh\n:'), 'ubuntu')).toThrow('Not a regular file');
  });

  it.each(['rootish', 'ubuntu', 'ROOT', '', 'root # comment', 'root; id'])('refuses run-as value %j', value => {
    expect(() => prepareRunbookScript(file('step.sh', `# aiwg-run-as: ${value}\n:`), 'ubuntu')).toThrow('Invalid aiwg-run-as');
  });

  it('refuses a conflicting run-as after root', () => {
    expect(() => parseRunbookMarkers('# aiwg-run-as: root\n# aiwg-run-as: ubuntu')).toThrow('Invalid aiwg-run-as');
  });

  it.each(['# aiwg-requires lib.sh', '# aiwg-run-as root'])('refuses malformed header %j', source => {
    expect(() => parseRunbookMarkers(source)).toThrow('Malformed runbook marker');
  });

  it('keeps marker-looking body text opaque', () => {
    expect(parseRunbookMarkers("#!/bin/bash\ncat <<'EOF'\n# aiwg-run-as: nobody\n# aiwg-requires: missing.sh\nEOF\n")).toEqual({ requires: [], runAs: undefined });
  });

  it('refuses escaping, sibling-prefix and broken symlinks', () => {
    const sibling = join(directory, 'scripts with spaces-extra');
    mkdirSync(sibling);
    writeFileSync(join(sibling, 'outside.sh'), 'outside');
    symlinkSync(join(sibling, 'outside.sh'), join(scripts, 'escape.sh'));
    symlinkSync(join(directory, 'missing.sh'), join(scripts, 'broken.sh'));
    const script = file('step.sh', '# aiwg-requires: escape.sh\n:');
    expect(() => prepareRunbookScript(script, 'ubuntu')).toThrow('escapes script directory');
    writeFileSync(script, '# aiwg-requires: broken.sh\n:');
    expect(() => prepareRunbookScript(script, 'ubuntu')).toThrow();
  });

  it('accepts contained symlinks and uses the real script directory', () => {
    mkdirSync(join(scripts, 'nested'));
    const target = join(scripts, 'nested', 'target.sh');
    writeFileSync(target, 'helper');
    symlinkSync(target, join(scripts, 'lib.sh'));
    const script = file('step.sh', '# aiwg-requires: lib.sh\n:');
    const alias = join(directory, 'alias.sh');
    symlinkSync(script, alias);
    expect(prepareRunbookScript(alias, 'ubuntu').plan.libraries[0].path).toBe(realpathSync(target));
  });

  it('refuses a missing or non-file script and missing configured user', () => {
    expect(() => prepareRunbookScript(join(scripts, 'missing.sh'), 'ubuntu')).toThrow();
    expect(() => prepareRunbookScript(scripts, 'ubuntu')).toThrow('Not a regular file');
    expect(() => prepareRunbookScript(file('step.sh'), '')).toThrow('configured execution user');
  });

  it('CLI emits JSON or refuses without payload and never executes script content', () => {
    const sentinel = join(directory, 'must-not-exist');
    const script = file('step.sh', `# aiwg-run-as: root\ntouch '${sentinel}'\n`);
    const run = (...args: string[]) => spawnSync(process.execPath, [helper, ...args], { encoding: 'utf8', timeout: 10_000 });
    const success = run(script, 'ubuntu');
    expect(success.status).toBe(0);
    expect(JSON.parse(success.stdout).plan.command).toEqual(['sudo', '-n', 'bash', '-s']);
    writeFileSync(script, '# aiwg-requires: missing.sh\n:');
    const refused = run(script, 'ubuntu');
    expect(refused.status).toBe(1);
    expect(refused.stdout).toBe('');
    expect(refused.stderr).toContain('Runbook refused:');
    expect(run().status).toBe(1);
    expect(existsSync(sentinel)).toBe(false);
  });

  it('runs the CLI through a symlinked installation path', () => {
    const alias = join(directory, 'helper.mjs');
    symlinkSync(helper, alias);
    const result = spawnSync(process.execPath, [alias, file('step.sh', '# aiwg-run-as: root\n:'), 'ubuntu'], {
      encoding: 'utf8', timeout: 10_000,
    });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).plan.runAs).toBe('root');
  });

  it('ships the identical helper in the ops plugin', () => {
    expect(readFileSync('agentic/code/plugins/ops/tools/runbook-script.mjs', 'utf8')).toBe(readFileSync(helper, 'utf8'));
  });
});
