// Summarize normalized offline recovery history in seconds without inventing missing observations.
export function assessRecoveryBackpressure(history, alertThreshold = 0.3) {
  const unavailable = reason => ({ status: 'unavailable', reason,
    inputs: { lambda: null, T: null, p: null, r: null }, load: null, n: null, alert: null });
  if (!history) return unavailable('run history unavailable');
  const { window_seconds: window, merges, qualification_seconds: qualification, recovery_seconds: recovery } = history;
  const durations = values => Array.isArray(values) && values.every(value => Number.isFinite(value) && value >= 0);
  if (!Number.isFinite(window) || window < 604800 || !Number.isSafeInteger(merges) || merges < 0
      || !durations(qualification) || !qualification.length || !durations(recovery) || recovery.length > merges) {
    return unavailable('need a complete week, merge count, qualification durations and per-culprit recovery durations');
  }
  const mean = values => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
  const inputs = { lambda: merges / window, T: mean(qualification),
    p: merges ? recovery.length / merges : 0, r: mean(recovery) };
  const load = inputs.lambda * inputs.p * inputs.r;
  return { status: load >= 1 ? 'saturated' : 'available', inputs, load,
    n: load >= 1 ? null : inputs.lambda * inputs.T / (1 - load), alert: load > alertThreshold,
    window_seconds: window, samples: { merges, qualifications: qualification.length, culprits: recovery.length } };
}
