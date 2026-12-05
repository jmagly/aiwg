// Unit tests for maybeWarnProjectIsolation — covers warning text equality,
// 3-second delay, Ctrl-C cancellation, env-var suppression, and
// activity-log integration. Filesystem signals are injected by pointing
// `cwd` at a real tmp tree so the detect.ts integration is exercised
// alongside the warning path.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as detection from '../../../../src/cli/project-isolation/detect.js';
import {
  maybeWarnProjectIsolation,
  WARNING_TEXT,
  GLOBAL_INSTALL_INFO,
  DEFAULT_DELAY_MS,
} from '../../../../src/cli/project-isolation/warning.js';

describe('maybeWarnProjectIsolation', () => {
  let base: string;
  let root: string;
  let writes: string[];
  let activity: Array<{ op: string; summary: string }>;

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'aiwg-warn-'));
    // Nest the working dir deep enough that detectProjectSignal's bounded
    // MAX_PARENT_DEPTH=3 parent walk stays inside this temp tree and never
    // reaches the shared /tmp (which may contain a stray .git on dev boxes,
    // contaminating the no-signal expectation). #1629.
    root = join(base, 'p1', 'p2', 'p3', 'work');
    mkdirSync(root, { recursive: true });
    writes = [];
    activity = [];
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(base, { recursive: true, force: true });
  });

  const noopDelay = async (_ms: number) => ({ cancelled: false });
  const cancelDelay = async (_ms: number) => ({ cancelled: true });

  it('suppresses warning when AIWG_GLOBAL_INSTALL=1 (emits info, no delay)', async () => {
    const result = await maybeWarnProjectIsolation({
      cwd: root,
      home: '/home/alice',
      env: { AIWG_GLOBAL_INSTALL: '1' } as NodeJS.ProcessEnv,
      writer: (m) => writes.push(m),
      logActivity: async (op, summary) => { activity.push({ op, summary }); },
      delayWithCancel: noopDelay,
    });
    expect(result.outcome).toBe('global-install');
    expect(result.cancelled).toBe(false);
    expect(writes).toEqual([GLOBAL_INSTALL_INFO]);
    expect(activity).toEqual([]);
  });

  it('continues silently when a project signal is found in cwd', async () => {
    writeFileSync(join(root, 'package.json'), '{}');
    const result = await maybeWarnProjectIsolation({
      cwd: root,
      home: '/home/alice',
      env: {} as NodeJS.ProcessEnv,
      writer: (m) => writes.push(m),
      logActivity: async (op, summary) => { activity.push({ op, summary }); },
      delayWithCancel: noopDelay,
    });
    expect(result.outcome).toBe('project-signal-found');
    expect(writes).toEqual([]);
    expect(activity).toEqual([]);
  });

  it('continues silently when cwd is not $HOME/root/tmp and has no signals', async () => {
    // Arbitrary dir with no project signals — neither warn nor info.
    const result = await maybeWarnProjectIsolation({
      cwd: root,
      home: '/home/alice',
      env: {} as NodeJS.ProcessEnv,
      writer: (m) => writes.push(m),
      logActivity: async (op, summary) => { activity.push({ op, summary }); },
      delayWithCancel: noopDelay,
    });
    expect(result.outcome).toBe('cwd-ok');
    expect(writes).toEqual([]);
  });

  it('emits warning when cwd === $HOME with no signals', async () => {
    // Simulate user at $HOME: pass the tmp dir as both cwd and home so the
    // detect walk finds nothing. (Tmp dir has no project signals by default.)
    const result = await maybeWarnProjectIsolation({
      cwd: root,
      home: root,
      env: {} as NodeJS.ProcessEnv,
      writer: (m) => writes.push(m),
      logActivity: async (op, summary) => { activity.push({ op, summary }); },
      delayWithCancel: noopDelay,
    });
    expect(result.outcome).toBe('warned');
    expect(result.cancelled).toBe(false);
    expect(writes).toEqual([WARNING_TEXT]);
    expect(activity).toHaveLength(1);
    expect(activity[0]?.op).toBe('warn');
    expect(activity[0]?.summary).toContain('no-project-signal');
    expect(activity[0]?.summary).toContain(root);
  });

  it('exact warning text matches UC-NUA-002 verbatim', () => {
    // String equality — this is the regression fence against well-meaning
    // wordsmithing during reviews.
    expect(WARNING_TEXT).toBe(
      'No project detected here. AIWG will deploy to the current directory. To associate AIWG with a specific project, run this from your project root. Continuing in 3 seconds — press Ctrl-C to cancel.',
    );
  });

  it('default delay is 3 seconds', () => {
    expect(DEFAULT_DELAY_MS).toBe(3000);
  });

  it('Ctrl-C cancellation returns cancelled:true and skips activity-log write', async () => {
    const result = await maybeWarnProjectIsolation({
      cwd: root,
      home: root,
      env: {} as NodeJS.ProcessEnv,
      writer: (m) => writes.push(m),
      logActivity: async (op, summary) => { activity.push({ op, summary }); },
      delayWithCancel: cancelDelay,
    });
    expect(result.outcome).toBe('cancelled');
    expect(result.cancelled).toBe(true);
    // Warning was emitted before the delay started — that's intended so the
    // user sees what they cancelled.
    expect(writes).toEqual([WARNING_TEXT]);
    // Activity log NOT written for cancelled runs (NFR-OBS-01 + A2).
    expect(activity).toEqual([]);
  });

  it('emits warning when cwd === / with no signals', async () => {
    // Isolate host filesystem contents while keeping the warning decision real.
    const detect = vi.spyOn(detection, 'detectProjectSignal')
      .mockReturnValue({ found: false, signal: null, foundAt: null });
    const delay = vi.fn(noopDelay);
    const result = await maybeWarnProjectIsolation({
      cwd: '/', home: '/home/alice', env: {},
      writer: m => writes.push(m),
      logActivity: async (op, summary) => { activity.push({ op, summary }); },
      delayWithCancel: delay,
    });
    expect(detect).toHaveBeenCalledWith('/');
    expect(result).toEqual({ outcome: 'warned', cancelled: false });
    expect(writes).toEqual([WARNING_TEXT]);
    expect(delay).toHaveBeenCalledWith(3000);
    expect(activity).toEqual([{ op: 'warn', summary: 'no-project-signal: /' }]);
  });

  it('activity-log failure does not block the warning return', async () => {
    const result = await maybeWarnProjectIsolation({
      cwd: root,
      home: root,
      env: {} as NodeJS.ProcessEnv,
      writer: (m) => writes.push(m),
      logActivity: async () => { throw new Error('storage down'); },
      delayWithCancel: noopDelay,
    });
    expect(result.outcome).toBe('warned');
    expect(result.cancelled).toBe(false);
  });
});
