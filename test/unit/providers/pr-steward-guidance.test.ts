// Exercise installed PR guidance through real Claude deploys using only temp project/HOME data.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deploy } from '../../../tools/agents/providers/claude.mjs';
import { migrateClaudeReservedSkills } from '../../../tools/agents/providers/claude-skill-names.mjs';
import { deployPrStewardGuidance, renderPrStewardGuidance } from '../../../tools/agents/providers/claude-pr-steward.mjs';
import { recordManagedCommands } from '../../../src/plugin/command-ownership.js';
import { translateSkillsToCommands } from '../../../src/plugin/skill-command-translator.js';
import { mirrorSkillDirsToUserScope } from '../../../src/cli/scope-resolver.js';
import { countRecordedFrameworkArtifacts } from '../../../src/cli/handlers/use-owned-counts.js';
import { planDeploymentRemoval } from '../../../src/providers/deployment-removal.js';
import { readAiwgConfig, resolveDelivery } from '../../../src/config/aiwg-config.js';

let root: string, project: string, home: string, file: string;
const write = (name: string, body: string) => { fs.mkdirSync(path.dirname(name), { recursive: true }); fs.writeFileSync(name, body); };
const receipt = () => JSON.parse(fs.readFileSync(path.join(path.dirname(file), '.aiwg-manifest.json'), 'utf8'));
const hash = (body: string) => `sha256:${createHash('sha256').update(body).digest('hex')}`;
const policy = { pr_steward_guidance: true, mode: 'pr-required', default_branch: 'trunk',
  committer: { name: 'Fixture Operator', email: 'operator@example.invalid' },
  signing: { key: 'FIXTURE_KEY', format: 'ssh', enforce: 'commits' }, force_push_policy: 'never', require_ci_green: true };
function config(delivery: object = policy, forge = 'gitea') {
  write(path.join(project, '.aiwg/aiwg.config'), JSON.stringify({ version: '1.0', providers: ['claude'], installed: {},
    delivery, remotes: { issue_provider: forge } }));
}
const run = (extra = {}) => deploy({ target: project, srcRoot: root, mode: 'all', deploySkills: true, deployRules: true,
  contextFiles: false, attribution: false, hooks: false, quiet: true, ...extra });
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-pr-steward-'));
  project = path.join(root, 'project'); home = path.join(root, 'home');
  file = path.join(project, '.claude/skills/steward/SKILL.md');
  fs.mkdirSync(path.join(root, 'agentic/code/frameworks'), { recursive: true });
  write(path.join(root, 'agentic/code/providers/capability-matrix.yaml'), fs.readFileSync('agentic/code/providers/capability-matrix.yaml', 'utf8'));
  write(path.join(root, 'agentic/code/addons/fixture/skills/safe/SKILL.md'), '---\nname: safe\nkernel: true\n---\nSynthetic skill\n');
  vi.stubEnv('AIWG_ROOT', root); vi.stubEnv('HOME', home); vi.stubEnv('XDG_CONFIG_HOME', path.join(home, '.config'));
  vi.stubEnv('AIWG_RESOLVE_IMPL_FROM', 'src');
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  fs.cpSync('test/fixtures/providers/pr-steward/installed', path.join(root, 'agentic/code/addons/fixture'), { recursive: true });
  write(path.join(project, '.gitea/workflows/ci.yml'), 'jobs:\n  verify:\n    steps:\n      - run: npm run lint:fixture && npm run typecheck && npm run build-fixture && npm test\n');
  write(path.join(project, 'WORKSPACE.md'), fs.readFileSync('test/fixtures/providers/pr-steward/WORKSPACE.md', 'utf8'));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });

describe('Claude PR Steward guidance (#4520)', () => {
  it('honors explicit opt-out on deploy and refresh', async () => {
    const delivery = { pr_steward_guidance: false };
    config(delivery);
    await run(); await run();
    for (const base of [project, home]) for (const name of ['steward', 'babysit']) {
      expect(fs.existsSync(path.join(base, '.claude/skills', name))).toBe(false);
    }
  });
  it('derives policy and declared inputs, stamps and receipts the sole guidance output, then refreshes', async () => {
    config(); await run({ deployVersion: '2026.11.9-fixture' });
    const first = fs.readFileSync(file, 'utf8');
    for (const text of ['Fixture Operator <operator@example.invalid>', 'FIXTURE_KEY', 'ssh', 'never force-push',
      'pr-required', 'trunk', 'aiwg discover', 'Fixture rationale', 'npm run lint:fixture', 'npm run build-fixture', 'npm test', 'npm run typecheck', 'npm run build:cli', '.github/workflows/', 'CHANGELOG.md',
      'Gitea', 'only git-state watching', 'Never merge', 'No AI attribution', 'Fixture attribution safeguard']) expect(first).toContain(text);
    expect(first).not.toContain('never infer this command');
    expect(first).not.toMatch(/^Co-Authored-By:|^Generated with /im);
    expect(fs.existsSync(path.join(path.dirname(file), '.aiwg-managed'))).toBe(true);
    expect(receipt().managed['SKILL.md']).toMatchObject({ hash: hash(first), kind: 'pr-steward-guidance' });
    expect(first).toContain('aiwg:managed v2026.11.9-fixture');
    expect(receipt().managed['SKILL.md'].version).toBe('2026.11.9-fixture');
    expect((await countRecordedFrameworkArtifacts(project, 'claude', 'all', root, [])).skills).toBe(2);
    expect(fs.lstatSync(file).isFile()).toBe(true); expect(fs.statSync(file).nlink).toBe(1);
    migrateClaudeReservedSkills(path.dirname(path.dirname(file)), {});
    expect(fs.readFileSync(file, 'utf8')).toBe(first);
    config({ ...policy, mode: 'direct', force_push_policy: 'own-branch-only', committer: { name: 'Other', email: 'other@example.invalid' },
      signing: { key: 'SECOND_KEY', format: 'openpgp', enforce: 'all' } }, 'github');
    await run();
    const second = fs.readFileSync(file, 'utf8');
    for (const text of ['Other <other@example.invalid>', 'SECOND_KEY', 'openpgp', 'own-branch-only', 'direct', 'GitHub']) expect(second).toContain(text);
    expect(second).not.toContain('FIXTURE_KEY');
    expect(receipt().managed['SKILL.md'].hash).toBe(hash(second));
    expect(fs.existsSync(path.join(project, '.claude/skills/babysit'))).toBe(false);
    expect(fs.existsSync(path.join(home, '.claude/skills/steward'))).toBe(false);
  });
  it('projects loaded policy by default, omits absent frameworks, and regenerates source changes', async () => {
    config({}); await run();
    expect(fs.readFileSync(file, 'utf8')).toContain('Fixture rationale');
    expect(Buffer.byteLength(fs.readFileSync(file))).toBeLessThan(16 * 1024);
    const template = path.join(root, 'agentic/code/addons/fixture/templates/pull-requests/description.md');
    fs.appendFileSync(template, '\n## Fixture follow-up\n');
    write(path.join(root, 'agentic/code/addons/fixture/rules/no-attribution.core.md'), '# Core\n\nUpdated fixture attribution safeguard.\n');
    await run(); expect(fs.readFileSync(file, 'utf8')).toContain('Fixture follow-up');
    expect(fs.readFileSync(file, 'utf8')).toContain('Updated fixture attribution safeguard');
    fs.rmSync(path.join(root, 'agentic/code/addons/fixture/rules'), { recursive: true });
    fs.rmSync(path.join(root, 'agentic/code/addons/fixture/skills/aiwg-pr'), { recursive: true });
    fs.rmSync(path.join(project, '.claude'), { recursive: true });
    await run(); expect(fs.existsSync(file)).toBe(false);
  });
  it('uses target actors, transport, closure and local CI timing without credentials', async () => {
    config({ ...policy, merge: 'local-signed', auto_close_issues: false });
    const name = path.join(project, '.aiwg/aiwg.config');
    const value = JSON.parse(fs.readFileSync(name, 'utf8'));
    value.remotes.tracker_actor = { login: 'fixture', forbid_actors: ['fixture-bot'] };
    value.remotes.transport = { login: 'fixture', protocol: 'ssh', helper: 'tools/fixture-push.sh' };
    write(name, JSON.stringify(value));
    fs.appendFileSync(path.join(project, 'WORKSPACE.md'), '\n## CI policy: verify locally, CI after merge\nPRs do not run CI. Verify locally; require green post-merge CI.\n');
    await run();
    const body = fs.readFileSync(file, 'utf8');
    for (const text of ['local-signed', 'fixture-bot', 'tools/fixture-push.sh', 'do not auto-close', 'PRs do not run CI']) expect(body).toContain(text);
    const plan = planDeploymentRemoval(project, 'claude', 'all');
    expect(plan.decisions).toContainEqual(expect.objectContaining({ path: file, action: 'remove' }));
    fs.appendFileSync(file, '\nOperator addition');
    expect(planDeploymentRemoval(project, 'claude', 'all').decisions).toContainEqual(expect.objectContaining({ path: file, action: 'preserve' }));
  });
  it('retains summary and core policy across later unrelated addon deployment passes', async () => {
    config({}); await run();
    expect(fs.existsSync(path.join(project, '.claude/rules/delivery-policy.md'))).toBe(false);
    const unrelated = path.join(root, 'agentic/code/addons/unrelated');
    write(path.join(unrelated, 'skills/other/SKILL.md'), '---\nname: other\nkernel: true\n---\nOther fixture\n');
    await run({ srcRoot: unrelated });
    const body = fs.readFileSync(file, 'utf8');
    for (const text of ['Fixture rationale', 'Fixture attribution safeguard', 'aiwg discover', 'never force-push']) expect(body).toContain(text);
  });
  it('refreshes from previously deployed inputs without projecting managed-marker text', async () => {
    config(); await run();
    await deployPrStewardGuidance(project);
    expect(fs.readFileSync(file, 'utf8')).toContain('No AI attribution in commits, PRs, comments or docs.');
    expect(fs.readFileSync(file, 'utf8').match(/aiwg:managed/g)).toHaveLength(1);
  });
  it('rejects oversized projection atomically and never silently drops declared gates', async () => {
    config(); await run();
    const first = fs.readFileSync(file);
    write(path.join(project, 'WORKSPACE.md'), '## PR Steward verification commands\n- ' + 'long fixture gate '.repeat(2000));
    await expect(run()).rejects.toThrow('exceeds 16 KiB');
    expect(fs.readFileSync(file)).toEqual(first);
  });
  it('preserves unmanaged and operator-edited guidance with a notice, even under force', async () => {
    config(); write(file, 'Operator guidance');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await run({ force: true });
    expect(fs.readFileSync(file, 'utf8')).toBe('Operator guidance');
    expect(warn.mock.calls.flat().join()).toMatch(/guidance.*(untouched|skip)/i);
    fs.unlinkSync(file); await run();
    fs.appendFileSync(file, '\nOperator addition\n');
    await run({ force: true });
    expect(fs.readFileSync(file, 'utf8')).toContain('Operator addition');
    config({ pr_steward_guidance: false }); await run();
    expect(fs.readFileSync(file, 'utf8')).toContain('Operator addition');
  });
  it('disables only verified managed guidance and leaves unrelated files and receipts', async () => {
    config(); await run();
    write(path.join(path.dirname(file), 'local.txt'), 'Keep');
    write(path.join(project, '.claude/skills/babysit/SKILL.md'), 'Other operator guidance');
    config({ pr_steward_guidance: false }); await run();
    expect(fs.existsSync(file)).toBe(false);
    expect(fs.readFileSync(path.join(path.dirname(file), 'local.txt'), 'utf8')).toBe('Keep');
    expect(fs.readFileSync(path.join(project, '.claude/skills/babysit/SKILL.md'), 'utf8')).toBe('Other operator guidance');
    expect(fs.existsSync(path.join(path.dirname(file), '.aiwg-managed'))).toBe(false);
    await run(); expect(fs.existsSync(file)).toBe(false);
  });
  it('records normal removal ownership and disables in copy mode without restoring guidance', async () => {
    config(); await run({ copyMode: true });
    const plan = planDeploymentRemoval(project, 'claude', 'all');
    expect(plan.decisions).toContainEqual(expect.objectContaining({ path: file, action: 'remove' }));
    config({ pr_steward_guidance: false }); await run({ copyMode: true });
    expect(fs.existsSync(file)).toBe(false);
  });
  it.each([false, true])('removes unchanged guidance through bundled removal and reports edits (edited=%s)', async edited => {
    config(); await run();
    const registered = (await readAiwgConfig(project))!;
    registered.installed.all = { deployedTo: { claude: { agents: 0, commands: 0, rules: 2, skills: 2 } } };
    write(path.join(project, '.aiwg/aiwg.config'), JSON.stringify(registered));
    if (edited) fs.appendFileSync(file, '\nOperator addition');
    const { removeBundledDeployment } = await import('../../../src/cli/handlers/remove-bundled.js');
    const result = await removeBundledDeployment(project, 'all', 'all', registered, ['claude'], { dryRun: false, keepRegistry: false });
    expect(result.exitCode, result.message).toBe(0);
    expect(fs.existsSync(file)).toBe(edited);
    if (edited) {
      expect(fs.readFileSync(file, 'utf8')).toContain('Operator addition');
      expect(result.message).toContain('modified or unverifiable managed file');
    }
    expect(fs.readFileSync(path.join(project, '.gitea/workflows/ci.yml'), 'utf8')).toContain('npm run lint:fixture');
  });
  it.each([true, false])('never translates managed=%s project guidance into a command with an inclusive filter', async managed => {
    config(); await run();
    if (!managed) fs.unlinkSync(path.join(path.dirname(file), '.aiwg-manifest.json'));
    const commands = path.join(project, '.claude/commands');
    const result = await translateSkillsToCommands(path.join(project, '.claude/skills'), {
      provider: 'claude', targetDir: commands, projectPath: project, nameFilter: () => true,
    });
    expect(result.errors).toEqual([]);
    expect(result.translated.map(entry => entry.skillName)).toContain('aiwg-pr');
    expect(result.translated.map(entry => entry.skillName)).not.toContain('steward');
    expect(fs.existsSync(path.join(commands, 'steward.md'))).toBe(false);
  });
  it.each([false, true])('retires only unedited legacy guidance wrappers (edited=%s)', async edited => {
    config(); await run();
    const dir = path.join(project, '.claude/commands'), command = path.join(dir, 'steward.md');
    const original = '# Legacy generated PR guidance wrapper\n';
    write(command, original);
    await recordManagedCommands(dir, [{ filename: 'steward.md', content: original, sourcePath: file }], 'fixture', 'bundled');
    if (edited) fs.appendFileSync(command, 'Operator notes\n');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const options = { provider: 'claude', targetDir: dir, nameFilter: () => false };
    await translateSkillsToCommands(path.dirname(path.dirname(file)), { ...options, dryRun: true });
    expect(fs.existsSync(command)).toBe(true);
    await translateSkillsToCommands(path.dirname(path.dirname(file)), options);
    expect(fs.existsSync(command)).toBe(edited);
    if (edited) {
      expect(fs.readFileSync(command, 'utf8')).toContain('Operator notes');
      expect(warn.mock.calls.flat().join()).toContain('operator-edited');
    } else expect(JSON.parse(fs.readFileSync(path.join(dir, '.aiwg-manifest.json'), 'utf8')).managed['steward.md']).toBeUndefined();
    expect(fs.existsSync(file)).toBe(true);
  });
  it('keeps deployed project guidance out of user-scope mirrors and preserves global operator notes', async () => {
    config(); await run();
    const source = path.join(project, '.claude/skills'), target = path.join(home, '.claude/skills');
    const result = await mirrorSkillDirsToUserScope([source], target);
    expect(result.entries).toContain('aiwg-pr');
    expect(result.entries).not.toContain('steward');
    expect(fs.existsSync(path.join(target, 'steward/SKILL.md'))).toBe(false);
    write(path.join(target, 'steward/SKILL.md'), 'Global operator notes');
    await mirrorSkillDirsToUserScope([source], target);
    expect(fs.readFileSync(path.join(target, 'steward/SKILL.md'), 'utf8')).toBe('Global operator notes');
    expect((await mirrorSkillDirsToUserScope([source], source)).entries).not.toContain('steward');
  });
  it('never emits guidance for user scope and rejects unsafe direct output locations', async () => {
    config(); await deployPrStewardGuidance(project, { scope: 'user' });
    expect(fs.existsSync(file)).toBe(false);
    await deployPrStewardGuidance(project, { userScope: true });
    expect(fs.existsSync(file)).toBe(false);
    const other = path.join(root, 'external'); fs.mkdirSync(other);
    fs.mkdirSync(path.dirname(path.dirname(file)), { recursive: true });
    fs.symlinkSync(other, path.dirname(file));
    await deployPrStewardGuidance(project);
    expect(fs.readdirSync(other)).toEqual([]);
  });
  it('omits missing inputs, does not treat tag-only signing as commit signing, and obeys dry-run', async () => {
    config({ pr_steward_guidance: true }); fs.unlinkSync(path.join(project, 'WORKSPACE.md'));
    await run({ dryRun: true }); expect(fs.existsSync(file)).toBe(false);
    await run();
    const text = fs.readFileSync(file, 'utf8');
    for (const section of ['## Verification', '## Signing', '## Off-limits']) expect(text).not.toContain(section);
    expect(text).toContain('No verification commands declared'); expect(text).toContain('No commit signing configuration declared');
    expect(text).toContain('npm run lint:fixture');
    config({ ...policy, signing: { key: 'TAG_KEY', enforce: 'tags' } }); await run();
    expect(fs.readFileSync(file, 'utf8')).not.toContain('sign every commit');
    config({ pr_steward_guidance: false }); await run({ dryRun: true }); expect(fs.existsSync(file)).toBe(true);
    await run(); expect(fs.existsSync(file)).toBe(false);
  });
  it('renders the other declared delivery policies without inventing keys, commands or a forge', () => {
    const rendered = renderPrStewardGuidance({ delivery: { mode: 'feature-branch', force_push_policy: 'allowed',
      require_ci_green: false, require_signed_commits: true, signing: { key_file: 'keys/repo.pub', program: 'fixture-signer' } },
      remotes: { issue_provider: 'local' } }, '', resolveDelivery);
    for (const text of ['feature-branch', 'never force-push', 'not a delivery completion requirement', 'key file keys/repo.pub',
      'fixture-signer', 'every commit must be signed', 'Local tracker']) expect(rendered).toContain(text);
    expect(rendered).not.toContain('npm ');
    expect(renderPrStewardGuidance({}, '', resolveDelivery)).toContain('Forge undeclared');
  });
  it.each(['symlink', 'hardlink', 'parent-symlink'])('preserves unsafe %s guidance locations', async kind => {
    config(); const outside = path.join(root, 'operator'); write(outside, 'Operator file');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (kind === 'symlink') fs.symlinkSync(outside, file);
    else if (kind === 'hardlink') fs.linkSync(outside, file);
    else { const other = path.join(root, 'external'); fs.mkdirSync(other); fs.rmdirSync(path.dirname(file)); fs.symlinkSync(other, path.dirname(file)); }
    await run({ force: true }); expect(fs.readFileSync(outside, 'utf8')).toBe('Operator file');
    expect(fs.existsSync(path.join(home, '.claude/skills/steward'))).toBe(false);
  });
  it('runs the deployment CLI offline against temp HOME and refreshes the same managed file', () => {
    config();
    const args = ['--import', 'tsx', 'tools/agents/deploy-agents.mjs', '--source', path.join(root, 'agentic/code/addons/fixture'),
      '--target', project, '--provider', 'claude', '--skills-only', '--no-context-files'];
    const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, '.config'), AIWG_RESOLVE_IMPL_FROM: 'src' };
    execFileSync(process.execPath, args, { env, encoding: 'utf8', timeout: 60_000 });
    expect(fs.readFileSync(file, 'utf8')).toContain('FIXTURE_KEY');
    config({ pr_steward_guidance: false });
    execFileSync(process.execPath, args, { env, encoding: 'utf8', timeout: 60_000 });
    expect(fs.existsSync(file)).toBe(false);
  }, 130_000);
});
