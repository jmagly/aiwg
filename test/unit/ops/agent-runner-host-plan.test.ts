// Planning is an artifact-authoring Ops capability, never a provisioning DAG.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import yaml from 'js-yaml';
import { buildOpsSchemaRegistry, validateOpsTemplateFile } from '../../../tools/validation/ops-template-conformance.mjs';

const root = resolve('agentic/code/frameworks/ops-complete');
const read = (file: string) => readFileSync(resolve(root, file), 'utf8');
const flowPath = 'flows/agent-runner-host-plan.playbook.yaml';
const capabilityPath = 'capabilities/agent-runner-plan-draft.yaml';

describe('persistent runner host planning contract (#3749)', () => {
  it('uses valid existing Ops contracts and only the artifact authoring capability', () => {
    const registry = buildOpsSchemaRegistry(process.cwd());
    for (const file of [flowPath, capabilityPath]) {
      expect(validateOpsTemplateFile(resolve(root, file), registry).diagnostics).toEqual([]);
    }
    const flow = yaml.load(read(flowPath)) as any;
    const capability = yaml.load(read(capabilityPath)) as any;
    expect(flow.spec.steps.map((step: any) => step.capability)).toEqual(['agent-runner-plan-draft']);
    expect(flow.spec.steps[0].inputs).toEqual([
      { name: 'host', from: 'vars.host' },
      { name: 'audit_report', from: 'vars.audit_report' },
    ]);
    expect(capability.spec.agent).toBe('ops-runbook-executor');
    expect(capability.spec.outputs).toContainEqual({ name: 'plan_path', type: 'path' });
    expect(capability.spec).not.toHaveProperty('rollback_capability');
  });

  it('requires configured artifact routing, readback and refusal of host mutation', () => {
    const contract = read(capabilityPath);
    expect(contract).toContain('aiwg artifacts path --json --check-write');
    expect(contract).toContain('returned artifact_root at ops/plans/agent-runner-host/');
    expect(contract).toContain('Stop on an unavailable configured');
    expect(contract).toContain('return its real plan_path only after verifying the saved artifact');
    expect(contract).toContain('Reject --apply');
    expect(contract).toContain('Do not invoke host-standup, host-verify or dead-man helpers during planning');
    expect(contract).toContain('ops-information-governance before emission');
  });

  it('covers each provider, resource custody and existing operational handoffs', () => {
    const template = read('templates/agent-runner-host-plan.md');
    for (const cli of ['codex', 'claude', 'muse', 'grok', 'pi', 'hermes', 'opencode']) {
      expect(template).toContain(`| ${cli} |`);
    }
    for (const control of ['MemoryMax', 'CPUQuota', 'Linger=yes', 'Restart=on-failure',
      'OpenBao', 'LoadCredential=', 'tmpfs', 'CMDB', 'lib-deadman.sh', 'rollback.sh',
      'aiwg-requires', 'aiwg-run-as', 'NOT RUN', 'UNKNOWN', 'kill switch']) {
      expect(template, control).toContain(control);
    }
  });

  it('keeps extended host collection unprivileged and metadata-only', () => {
    const audit = readFileSync('agentic/code/extensions/sys/skills/sys-host-audit.md', 'utf8');
    for (const probe of ['du -x', 'smartctl -H', 'journalctl --disk-usage', 'snap list --all',
      'systemctl --user', 'Linger', 'sshd -T', 'sudoers', 'config/live-host-inventory.yaml']) {
      expect(audit, probe).toContain(probe);
    }
    expect(audit).toContain('never config contents');
    expect(audit).toContain('never update');
    expect(audit).not.toMatch(/sudo -[nS]|smartctl -[ts]|journalctl --vacuum|snap remove/);
  });

  it.each([flowPath, capabilityPath, 'templates/agent-runner-host-plan.md', 'docs/agent-runner-host-plan.md'])(
    'ships %s in the existing ops plugin', file => {
      expect(readFileSync(resolve('agentic/code/plugins/ops', file), 'utf8')).toBe(read(file));
    },
  );
});
