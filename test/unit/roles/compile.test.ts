import { readFileSync } from 'node:fs';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compileAccessRole } from '../../../src/roles/compile.js';
import { checkRoleAction, resolveRoleAction } from '../../../src/roles/action.js';
import { resolveHitlAuthorization } from '../../../src/policy/hitl.js';
const roleYaml = (name: string) => readFileSync(`agentic/code/frameworks/ops-complete/templates/roles/${name}.yaml`, 'utf8');
const brief = { allowedPaths: ['docs/**'], forbiddenPaths: ['docs/private/**'] };
describe('canonical role compilation and existing permission resolution', () => {
  it.each(['minimal', 'research', 'ops', 'incident'])('validates and compiles %s as OpsRole and WorkflowRole', name => {
    const yaml = roleYaml(name);
    const role = compileAccessRole(yaml);
    const workflow = compileAccessRole(yaml.replace('ops.aiwg.io/v1', 'workflow.aiwg.io/v1').replace('kind: OpsRole', 'kind: WorkflowRole'));
    expect(workflow).toEqual({ ...role, digest: workflow.digest });
    expect(role.name).toBe(name);
    expect(role.auditLevel).toBe(name === 'research' ? 'minimal' : name === 'incident' ? 'verbose' : 'standard');
    expect(role.permissions.sandbox).toBe(name === 'ops' ? 'workspace-write' : 'read-only');
    expect(role.hitlCategories).toContain('repo.read');
    if (name !== 'ops') expect(role.permissions.allowTools).not.toContain('Bash');
  });
  it('research refuses Write/Edit and outside-brief paths, with the role name', () => {
    const role = compileAccessRole(roleYaml('research'));
    for (const tool of ['Write', 'Edit', 'Bash', 'Unknown']) expect(resolveRoleAction(role,
      { tool, paths: ['docs/a.md'], blastRadius: 'low' }, brief)).toMatchObject({ decision: 'deny', reason: expect.stringContaining("Role 'research'") });
    for (const path of ['src/main.ts', 'docs/private/a.md', '../outside', '/etc/passwd', 'docs/../src/a']) {
      expect(resolveRoleAction(role, { tool: 'Read', paths: [path], blastRadius: 'low' }, brief).decision).toBe('deny');
    }
    expect(resolveRoleAction(role, { tool: 'Read', paths: ['docs/a.md'], blastRadius: 'low' }, brief))
      .toEqual({ decision: 'escalate', reason: "Role 'research': gate approval required; missing grant: approval for a low-impact action" });
  });
  it('names the missing grant in every refusal', () => {
    const role = compileAccessRole(roleYaml('ops') + '  restrictions:\n    allowed_paths: [docs]\n');
    const reason = (action: object, scope = brief) => resolveRoleAction(role, { tool: 'Read', paths: ['docs/a.md'], blastRadius: 'low', ...action } as any, scope).reason;
    expect(reason({ tool: 'Unknown' })).toBe("Role 'ops': tool Unknown is outside role permissions; missing grant: tool Unknown");
    expect(reason({ blastRadius: 'critical' })).toContain('missing grant: critical-impact actions');
    expect(reason({ category: 'production' })).toContain('missing grant: category production');
    expect(reason({ paths: ['src/a'] })).toContain('missing grant: path "src/a" in the role and the brief');
    expect(reason({ paths: ['src/a'] }, { ...brief, allowedPaths: ['**'] })).toContain('missing grant: path "src/a" in the role');
    expect(reason({ paths: ['docs/private/a.md'] })).toContain('missing grant: path "docs/private/a.md", which the brief forbids');
    expect(reason({ paths: ['src/__aiwg_scope__'] })).toContain('missing grant: path "src" in the role');
  });
  it('checks explicit deny precedence, prefix boundaries and blast radius ceiling', () => {
    const role = compileAccessRole(roleYaml('ops') + '  restrictions:\n    allowed_paths: [docs]\n');
    role.permissions.denyTools = ['Edit'];
    expect(resolveRoleAction(role, { tool: 'Edit', paths: ['docs/a'], blastRadius: 'low' }, brief).decision).toBe('deny');
    expect(resolveRoleAction(role, { tool: 'Write', paths: ['docs/a'], blastRadius: 'low' }, brief).decision).toBe('allow');
    expect(resolveRoleAction(role, { tool: 'Write', paths: ['docs/a'], blastRadius: 'critical' }, brief).reason).toContain('blast-radius');
    expect(resolveRoleAction(role, { tool: 'Read', paths: ['docs-other/a'], blastRadius: 'low' }, { ...brief, allowedPaths: ['**'] }).decision).toBe('deny');
  });
  it.each(['tools: nope', 'duplicate', 'alias', 'traversal'])('rejects malformed or unsafe role %s', kind => {
    let yaml = roleYaml('research');
    if (kind === 'tools: nope') yaml = yaml.replace('allow: [Read, Grep, Glob, WebFetch, WebSearch]', 'allow: nope');
    if (kind === 'duplicate') yaml += 'kind: OpsRole\n';
    if (kind === 'alias') yaml += 'extra: &a [*a]\n';
    if (kind === 'traversal') yaml += '    allowed_paths: [../private]\n';
    expect(() => compileAccessRole(yaml)).toThrow();
  });
  it('resolves symlinks and new-leaf ancestors before path authorization', async () => {
    const root = await mkdtemp(join(tmpdir(), 'aiwg-role-path-'));
    try {
      await mkdir(join(root, 'docs')); await mkdir(join(root, 'private'));
      await writeFile(join(root, 'private/a'), 'private');
      await symlink(join(root, 'private'), join(root, 'docs/link'));
      await symlink(join(root, 'private'), join(root, 'docs/link withspace'));
      await symlink(join(root, 'missing'), join(root, 'docs/dangling'));
      const role = compileAccessRole(roleYaml('ops'));
      expect((await checkRoleAction(root, role, { tool: 'Read', paths: ['docs/link/a'], blastRadius: 'low' }, brief)).decision).toBe('deny');
      expect((await checkRoleAction(root, role, { tool: 'Write', paths: ['docs/link/new'], blastRadius: 'low' }, brief)).decision).toBe('deny');
      for (const path of ['docs/link withspace/a', 'docs/dangling/a']) expect((await checkRoleAction(root, role, { tool: 'Read', paths: [path], blastRadius: 'low' }, brief)).decision).toBe('deny');
      expect((await checkRoleAction(root, role, { tool: 'Read', paths: ['docs/new'], blastRadius: 'low' }, brief)).decision).toBe('allow');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it('role HITL ceilings and gates take precedence over session authorization', () => {
    const context: any = { now: '2026-12-10T00:00:00Z', layers: [],
      accessRole: { role: compileAccessRole(roleYaml('research')), brief }, sessionAuthorization: { source: 'session-user',
        profile: { categories: ['repo.read', 'repo.edit'], repos: ['example/repo'], environments: ['local'], resources: ['**'],
          reversible: true, maxImpact: 'medium', expiresAt: '2026-12-11T00:00:00Z' } } };
    const action: any = { actor: 'researcher', inputDigest: 'sha256:' + 'a'.repeat(64), category: 'repo.edit', repo: 'example/repo', environment: 'local', resources: ['docs/a'], reversible: true, impact: 'low' };
    expect(resolveHitlAuthorization(action, context)).toMatchObject({ decision: 'deny', reason: "Role 'research': HITL category outside role; missing grant: category repo.edit" });
    action.category = 'repo.read';
    expect(resolveHitlAuthorization(action, context)).toMatchObject({ decision: 'escalate', reason: "Role 'research': gate approval required; missing grant: approval for a low-impact action" });
    action.impact = 'medium';
    expect(resolveHitlAuthorization(action, context).reason).toContain('blast-radius');
  });
});
