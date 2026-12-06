/**
 * Pressing Enter at every `aiwg setup project` prompt accepts the defaults
 * the prompts display, and the resulting plan stays valid (#4764).
 *
 * @source @src/cli/handlers/setup.ts
 * @source @src/cli/prompt-utils.ts
 * @implements #4764
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFileSync } from 'child_process';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import type { Interface as ReadlineInterface } from 'readline';

vi.mock('../../../src/models/worker-dispatch-offer.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/models/worker-dispatch-offer.js')>();
  return { ...actual, detectInstalledWorkerClis: vi.fn(() => []) };
});

import { buildSetupProjectPlan, applyInteractivePrompts } from '../../../src/cli/handlers/setup.js';

function blankRl(prompts: string[]): ReadlineInterface {
  return Object.assign(new EventEmitter(), {
    question: (prompt: string, cb: (a: string) => void) => { prompts.push(prompt); cb(''); },
    close: () => {},
  }) as unknown as ReadlineInterface;
}

describe('setup project: Enter accepts displayed defaults (#4764)', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'aiwg-setup-blank-'));
    execFileSync('git', ['init', '-q', '--initial-branch=fixture-main'], { timeout: 60_000, cwd: dir });
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it('returns the shown remote, branch and yes/no defaults and rebuilds a valid plan', async () => {
    const supplied = { projectDir: dir, workerDispatchChoice: 'decline' as const };
    const plan = await buildSetupProjectPlan({ ...supplied, yes: true });
    const shown = plan.next;
    const prompts: string[] = [];

    const prompted = await applyInteractivePrompts(plan, blankRl(prompts), undefined, supplied);

    expect(prompts).toContain(`Primary remote [${shown.remotes?.primary}]: `);
    expect(prompts).toContain(`Default branch [${shown.delivery?.default_branch}]: `);
    expect(prompted).toMatchObject({
      primary: shown.remotes?.primary,
      ci: shown.remotes?.ci,
      defaultBranch: shown.delivery?.default_branch,
      deliveryMode: shown.delivery?.mode,
      forcePushPolicy: shown.delivery?.force_push_policy,
      requireCiGreen: shown.delivery?.require_ci_green ?? true,
      autoCloseIssues: shown.delivery?.auto_close_issues ?? true,
      requireSignedCommits: shown.delivery?.require_signed_commits ?? false,
      providers: shown.providers,
    });
    expect(prompted.primary).not.toBe('');
    expect(prompted.defaultBranch).not.toBe('');
    if (prompted.issueProvider !== 'local') expect(prompted.issueTracker).toBe(shown.remotes?.issue_tracker);

    // The handler rebuilds the plan from these answers straight after prompting.
    const rebuilt = await buildSetupProjectPlan({ ...prompted, yes: true });
    expect(rebuilt.next.delivery?.default_branch).toBe(shown.delivery?.default_branch);
    expect(rebuilt.next.remotes?.primary).toBe(shown.remotes?.primary);
    expect(rebuilt.next.delivery?.mode).toBe(shown.delivery?.mode);
    expect(rebuilt.next.delivery?.force_push_policy).toBe(shown.delivery?.force_push_policy);
  });
});
