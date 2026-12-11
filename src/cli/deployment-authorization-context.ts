// Process-local scope, never an environment flag or a serializable authority.
import { AsyncLocalStorage } from 'node:async_hooks';

const deployment = new AsyncLocalStorage<boolean>();
export const deploymentAuthorized = (): boolean => deployment.getStore() === true;
export const withAuthorizedDeployment = <T>(work: () => Promise<T>): Promise<T> => deployment.run(true, work);
