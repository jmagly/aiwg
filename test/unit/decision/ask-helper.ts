import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, vi } from 'vitest';
import { JEV_CREDENTIAL_REF, type AdapterObservation, type DecisionAdapter, type DecisionAdapterRequest } from '../../../src/decision/index.js';

export const SECRET = 'fixture-token-never-print';

export class FakeAdapter implements DecisionAdapter {
  readonly id = 'jev';
  readonly version = '1.0.0';
  constructor(private readonly confidence = 0.93) {}

  async capabilities() {
    return {
      answerKinds: ['choice', 'ordinal-score', 'truth-probability'] as const,
      features: ['typed-output', 'structured-entries'],
      maxOptions: 255,
      maxLevels: 10,
      confidenceProfiles: ['typesafe-distribution-v1', 'typesafe-truth-v1'],
      executable: true,
      egress: { mode: 'network' as const, origin: 'https://api.typesafe.ai', region: 'us' },
    };
  }

  async evaluate(request: DecisionAdapterRequest): Promise<AdapterObservation> {
    const token = new TextDecoder().decode(await request.resolveCredential(JEV_CREDENTIAL_REF));
    expect(token).toBe(SECRET);
    const kind = request.definition.spec.answer.kind;
    const usage = { inputTokens: 12, outputTokens: 3, costUsd: null };
    if (kind === 'truth-probability') return {
      status: 'success',
      reason: 'none',
      value: this.confidence,
      uncertainty: { source: 'provider', profile: 'typesafe-truth-v1', calibration: 'vendor-claimed', confidence: null, distribution: null, calibrationRef: null },
      actualModel: 'jev-1.13.0',
      usage,
      requestId: null,
    };
    if (kind === 'ordinal-score') return {
      status: 'success',
      reason: 'none',
      value: 2,
      uncertainty: { source: 'provider', profile: 'typesafe-distribution-v1', calibration: 'vendor-claimed', confidence: this.confidence, distribution: { 0: 0.05, 1: 0.05, 2: 0.9, 3: 0, 4: 0 }, calibrationRef: null },
      actualModel: 'jev-1.13.0',
      usage,
      requestId: null,
    };
    return {
      status: 'success',
      reason: 'none',
      value: 'beta',
      uncertainty: { source: 'provider', profile: 'typesafe-distribution-v1', calibration: 'vendor-claimed', confidence: this.confidence, distribution: { alpha: 1 - this.confidence, beta: this.confidence }, calibrationRef: null },
      actualModel: 'jev-1.13.0',
      usage,
      requestId: null,
    };
  }
}

export function enabledEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return { AIWG_DECISION_ENABLED: '1', JEV_API_KEY: SECRET, ...extra };
}


export function scripted(values: Array<number | 'abstain' | 'error'>, delayMs = 0) {
  let calls = 0;
  let active = 0;
  let peak = 0;
  const adapter = new FakeAdapter();
  const evaluate = vi.spyOn(adapter, 'evaluate').mockImplementation(async request => {
    const value = values[calls++ % values.length]!;
    active += 1;
    peak = Math.max(peak, active);
    try {
      if (delayMs) await new Promise(resolve => setTimeout(resolve, delayMs));
      if (value === 'error') throw new Error('fake Jev failure');
      if (value === 'abstain') return { ...await new FakeAdapter().evaluate(request), status: 'abstained', reason: 'insufficient-information', value: undefined, uncertainty: null } as AdapterObservation;
      return new FakeAdapter(value).evaluate(request);
    } finally { active -= 1; }
  });
  return { adapter, evaluate, peak: () => peak };
}


export async function temporaryAskHome(directories: string[]): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), 'aiwg-ask-'));
  directories.push(directory);
  return directory;
}
