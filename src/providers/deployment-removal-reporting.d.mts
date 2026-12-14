// Type the per-invocation removal-reporting scope.
export function withDeploymentRemovalReporting<T extends unknown[], R>(work: (...args: T) => Promise<R>): (...args: T) => Promise<R>;
export function recordDeploymentRemovalBaseline(root: string, relativeFiles: string[]): void;
export function shouldReportDeploymentRemoval(file: string): boolean;
