// Report removals against files present before the outer deployment began.
import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';

const sessions = new AsyncLocalStorage();
export function withDeploymentRemovalReporting(work) {
  return (...args) => sessions.getStore() ? work(...args) : sessions.run(new Map(), () => work(...args));
}

export function recordDeploymentRemovalBaseline(root, relativeFiles) {
  const baseline = sessions.getStore();
  if (baseline && !baseline.has(root)) baseline.set(root, new Set(relativeFiles.map(file => path.join(root, file))));
}

export function shouldReportDeploymentRemoval(file) {
  const baseline = sessions.getStore();
  return !baseline || [...baseline.values()].some(files => files.has(file));
}
