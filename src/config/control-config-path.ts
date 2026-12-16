// Resolve a fixed project control config path without loading configuration readers or writers.
import { projectControlPath } from './project-artifacts-runtime.mjs';
export const getConfigPath = (projectDir: string): string => projectControlPath(projectDir, 'aiwg.config');
