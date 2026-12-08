import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ExecutorRegistry,
  type EventEnvelope,
  type MissionState,
} from '../../../src/serve/executor-registry.js';

const OWNER = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';
const OTHER = 'b2c3d4e5-f6a7-8901-bcde-f12345678901';
const TS = '2026-12-08T12:00:00.000Z';
const mutations: Array<[string, MissionState]> = [
  ['mission.assigned', 'assigned'],
  ['mission.started', 'running'],
  ['mission.progress', 'suspended'],
  ['mission.hitl_required', 'hitl-required'],
  ['mission.paused', 'paused'],
  ['mission.resumed', 'running'],
  ['mission.suspended', 'suspended'],
  ['mission.reconnected', 'running'],
  ['mission.completed', 'done'],
  ['mission.failed', 'failed'],
  ['mission.aborted', 'aborted'],
];

describe('ExecutorRegistry event ownership', () => {
  let root: string;
  let registry: ExecutorRegistry;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'executor-event-ownership-'));
    vi.stubEnv('HOME', root);
    vi.stubEnv('AIWG_EXECUTOR_IDENTITY_STORE', join(root, 'identities.json'));
    registry = new ExecutorRegistry(join(root, 'trusted', 'identities.json'));
    for (const executorId of [OWNER, OTHER]) {
      expect(registry.register({
        executor_id: executorId, name: 'synthetic', version: '1', spec_version: '1.0.0',
        transport_endpoints: { rest: 'http://127.0.0.1:8122', ws: 'ws://127.0.0.1:8121' },
        capabilities: ['resumable'],
      })).not.toHaveProperty('status');
    }
    registry.assignMission('owned', OWNER);
    registry.handleEvent({ event: 'mission.suspended', executor_id: OWNER, mission_id: 'owned',
      ts: '2026-12-08T11:00:00.000Z', data: { state: 'suspended' } });
  });

  afterEach(() => {
    registry.shutdown();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  function event(eventName: string, executorId = OTHER): EventEnvelope {
    return { event: eventName, executor_id: executorId, mission_id: 'owned', ts: TS,
      data: { pty_session_id: 'synthetic-pty', exit_code: 7, error: 'synthetic failure' } };
  }

  it.each(mutations)('ignores non-owner %s without changing the mission or history', eventName => {
    const before = structuredClone(registry.getMission('owned'));
    const ownerBefore = new Set(registry.getRegistration(OWNER)!.currentMissions);
    const otherBefore = new Set(registry.getRegistration(OTHER)!.currentMissions);
    const changes = vi.fn();
    const rejected = vi.fn();
    registry.on('mission:state_change', changes);
    registry.on('executor:event_rejected', rejected);

    registry.handleEvent(event(eventName));

    expect(registry.getMission('owned')).toEqual(before);
    expect(registry.getRegistration(OWNER)!.currentMissions).toEqual(ownerBefore);
    expect(registry.getRegistration(OTHER)!.currentMissions).toEqual(otherBefore);
    expect(changes).not.toHaveBeenCalled();
    expect(rejected).toHaveBeenCalledExactlyOnceWith({ event: eventName, executorId: OTHER,
      missionId: 'owned', ownerExecutorId: OWNER, reason: 'mission_not_owned' });
  });

  it.each(['suspended', 'paused'] as const)('resync skips a foreign %s mission and reconciles owned IDs', state => {
    if (state === 'paused') registry.transitionMission('owned', 'paused');
    registry.assignMission('other-owned', OTHER);
    registry.transitionMission('other-owned', 'paused');
    registry.assignMission('terminal', OTHER);
    registry.failMission('terminal', 'synthetic terminal');
    const before = structuredClone(registry.getMission('owned'));
    const terminalBefore = structuredClone(registry.getMission('terminal'));
    const changes = vi.fn();
    const rejected = vi.fn();
    registry.on('mission:state_change', changes);
    registry.on('executor:event_rejected', rejected);
    const resync: EventEnvelope = { event: 'executor.resync', executor_id: OTHER, ts: TS,
      data: { owned_mission_ids: ['owned', 'missing', 'terminal', 'other-owned'] } };

    registry.handleEvent(resync);

    expect(registry.getMission('owned')).toEqual(before);
    expect(registry.getMission('terminal')).toEqual(terminalBefore);
    expect(registry.getMission('other-owned')).toMatchObject({ state: 'running', updatedAt: TS,
      recentEvents: [resync] });
    expect(changes).toHaveBeenCalledExactlyOnceWith({ missionId: 'other-owned', executorId: OTHER,
      state: 'running', prevState: 'paused' });
    expect(rejected).toHaveBeenCalledExactlyOnceWith({ event: 'executor.resync', executorId: OTHER,
      missionId: 'owned', ownerExecutorId: OWNER, reason: 'mission_not_owned' });
  });

  it.each(mutations)('preserves owning executor behavior for %s', (eventName, state) => {
    const envelope = event(eventName, OWNER);
    const history = [...registry.getMission('owned')!.recentEvents];
    const rejected = vi.fn();
    registry.on('executor:event_rejected', rejected);

    registry.handleEvent(envelope);

    expect(registry.getMission('owned')).toMatchObject({ executorId: OWNER, state, updatedAt: TS,
      recentEvents: [...history, envelope] });
    if (eventName === 'mission.started') {
      expect(registry.getMission('owned')!.ptySessionRef).toBe('synthetic-pty');
    }
    if (['mission.completed', 'mission.failed', 'mission.aborted'].includes(eventName)) {
      expect(registry.getMission('owned')!.completedAt).toBe(TS);
      expect(registry.getRegistration(OWNER)!.currentMissions.has('owned')).toBe(false);
    } else {
      expect(registry.getRegistration(OWNER)!.currentMissions.has('owned')).toBe(true);
    }
    if (['mission.completed', 'mission.failed'].includes(eventName)) {
      expect(registry.getMission('owned')!.exitCode).toBe(7);
    }
    if (eventName === 'mission.failed') expect(registry.getMission('owned')!.error).toBe('synthetic failure');
    expect(rejected).not.toHaveBeenCalled();
  });

  it('ignores absent missions, missing IDs, unknown senders and empty resyncs', () => {
    const before = structuredClone(registry.getMission('owned'));
    const rejected = vi.fn();
    registry.on('executor:event_rejected', rejected);
    registry.handleEvent({ ...event('mission.completed'), mission_id: 'missing' });
    registry.handleEvent({ ...event('mission.completed'), mission_id: undefined });
    registry.handleEvent({ ...event('mission.completed'), executor_id: 'unregistered' });
    registry.handleEvent({ event: 'executor.resync', executor_id: OTHER, ts: TS });
    expect(registry.getMission('owned')).toEqual(before);
    expect(rejected).not.toHaveBeenCalled();
  });
});
