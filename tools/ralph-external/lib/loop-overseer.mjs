// Connect overseer decisions to durable loop stops and the existing resume path.
import { join } from 'node:path';
import { Overseer } from './overseer.mjs';
import { ExternalMultiLoopStateManager } from '../external-multi-loop-state-manager.mjs';

const LEVELS = ['log', 'warn', 'redirect', 'pause', 'abort'];

export function strongestIntervention(healthReport) {
  return healthReport.interventions.reduce((selected, intervention) =>
    !selected || LEVELS.indexOf(intervention.level) > LEVELS.indexOf(selected.level)
      ? intervention : selected, null);
}

/** A pause never negates a finished task, matching the completion-wins budget policy; an abort always stops. */
export function mustStop(intervention, analysis) {
  if (intervention?.level === 'abort') return true;
  return intervention?.level === 'pause' && !(analysis.completed && analysis.success);
}

export function initializeOverseer(owner, state) {
  owner.overseer = new Overseer(state.loopId, state.objective, {
    storagePath: join(owner.stateManager.getStateDir(), 'overseer'),
    escalationOptions: { projectRoot: owner.projectRoot },
    // The orchestrator persists the stop before notifying anyone.
    autoEscalate: false,
  });
  owner.behaviorDetector = owner.overseer.detector;
  owner.interventionSystem = owner.overseer.interventionSystem;
  owner.escalationHandler = owner.overseer.escalationHandler;
}

export function loadResumeState(owner) {
  // ralph-resume already selects a loop and passes its ID in the environment.
  const loopId = process.env.RALPH_LOOP_ID;
  if (loopId) {
    const manager = new ExternalMultiLoopStateManager(owner.projectRoot);
    owner.stateManager.setStateDir(manager.getLoopDir(loopId));
    owner.multiLoopManager = manager;
    owner.registeredLoopId = loopId;
  }
  return owner.stateManager.load();
}

export async function stopForOverseer(owner, state, intervention) {
  const aborted = intervention.level === 'abort';
  state.status = aborted ? 'aborted' : 'paused';
  state[aborted ? 'abortReason' : 'pauseReason'] = intervention.reason;
  owner.stateManager.save(state);

  // These paths return to the caller; a pause remains active for human resume.
  if (aborted) {
    await owner.completeMultiLoop('aborted');
  } else {
    if (owner.multiLoopManager && owner.registeredLoopId) {
      owner.multiLoopManager.updateLoop(owner.registeredLoopId, { status: 'paused' });
    }
    owner.cleanupLauncherRegistry(state.loopId, 'paused');
  }
  console.log(`OVERSEER: LOOP ${aborted ? 'ABORTED' : 'PAUSED'}`);
  console.log(`Reason: ${intervention.reason}`);

  try {
    await owner.overseer.escalate(intervention, { number: state.currentIteration });
  } catch (error) {
    console.warn(`[External Ralph] Overseer escalation failed: ${error.message}`);
  }
  return {
    success: false,
    reason: `${aborted ? 'Aborted' : 'Paused'} by overseer: ${intervention.reason}`,
    iterations: state.currentIteration,
    loopId: state.loopId,
  };
}
