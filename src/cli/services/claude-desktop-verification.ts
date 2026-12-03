import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { desktopApplicable, desktopTasks, LAUNCH_ID, managed, managedTask, object,
  scheduledTaskManualStep } from '../../providers/claude-desktop.js';
import { inspectClaudeDesktopSettings } from '../../providers/claude-desktop-settings.js';
import type { DeploymentVerificationFinding } from './deployment-verification.js';

export async function verifyClaudeDesktop(projectRoot: string): Promise<DeploymentVerificationFinding[]> {
  let launch: unknown;
  try { launch = JSON.parse(await readFile(path.join(projectRoot, '.claude/launch.json'), 'utf8')); }
  catch { /* Report missing/invalid launch below only when Desktop is applicable. */ }
  const owned = managed(launch, LAUNCH_ID) || object(launch) && Array.isArray(launch.configurations)
    && launch.configurations.some(entry => managed(entry, LAUNCH_ID));
  if (!desktopApplicable() && !owned) return [];
  const findings: DeploymentVerificationFinding[] = [];
  if (!object(launch) || !Array.isArray(launch.configurations)) {
    findings.push({ provider: 'claude', id: 'desktop-launch', severity: 'advisory',
      message: 'Desktop launch.json is absent or invalid; operator content was preserved.',
      remediation: 'Review launch.json and configure a preview server in Desktop UI.' });
  }
  const tasks = desktopTasks(projectRoot);
  let deployed = 0;
  for (const task of tasks) {
    try { if (managedTask(await readFile(task.file, 'utf8'), task.id)) deployed++; }
    catch { /* Missing/unreadable tasks are counted, without exposing file content. */ }
  }
  const settings = await inspectClaudeDesktopSettings(projectRoot);
  const disabled = settings.controls.some(control => control.key === 'disableDesktopLocalSessions');
  const manualStep = `${disabled ? 'Local sessions are disabled: ask the administrator to permit them before setup. ' : ''}${scheduledTaskManualStep(projectRoot)}`;
  findings.push({ provider: 'claude', id: 'desktop-scheduled-tasks', severity: 'advisory',
    message: `Desktop scheduled tasks: ${deployed}/${tasks.length} managed prompts present; support: degraded. UI configuration is unverified.`,
    remediation: manualStep, evidence: { surface: 'scheduled-tasks', support: 'degraded', deployed,
      expected: tasks.length, manualStep } });
  for (const control of settings.controls) findings.push({ provider: 'claude', id: `desktop-policy:${control.key}`,
    severity: 'advisory', message: control.message });
  for (const message of settings.diagnostics) findings.push({ provider: 'claude', id: 'desktop-policy-unreadable',
    severity: 'advisory', message });
  return findings;
}
