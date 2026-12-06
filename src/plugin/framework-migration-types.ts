/** Public types for framework workspace migration. */

export interface MigrationOptions {
  backup?: boolean;
  dryRun?: boolean;
  defaultFramework?: string;
  conflictStrategy?: 'skip' | 'overwrite' | 'keep-newest';
  preserveGitHistory?: boolean;
  rollbackOnError?: boolean;
  sourcePath?: string;
}

export interface MigrationResult {
  id: string;
  success: boolean;
  skipped?: boolean;
  reason?: string;
  backupPath?: string;
  validation: MigrationValidation;
  report: MigrationReport;
  errors: MigrationError[];
  conflicts: Conflict[];
  plan?: MigrationPlan;
  gitMoveUsed?: boolean;
  suggestions?: string[];
}

export interface MigrationValidation {
  safe?: boolean;
  warnings?: string[];
  frameworkSpecificMoved?: boolean;
  sharedResourcesMoved?: boolean;
  legacyCleanedUp?: boolean;
}

export interface MigrationReport {
  filesMoved: number;
  frameworkSpecificCount: number;
  sharedResourceCount: number;
  duplicatesFound?: number;
  mergedCount?: number;
  removedCount?: number;
}

export interface MigrationError {
  path: string;
  error: string;
  severity: 'warning' | 'error' | 'critical';
  context?: any;
}

export interface Conflict {
  type: 'file' | 'directory';
  path: string;
  resolution: string;
}

export interface MigrationPlan {
  frameworkSpecificMoves: number;
  sharedMoves: number;
}

export interface DuplicateInfo {
  path: string;
  frameworks: string[];
}

export interface MergeResult {
  conflicts: MergeConflict[];
  report: MergeReport;
}

export interface MergeConflict {
  path: string;
  resolution: string;
}

export interface MergeReport {
  duplicatesFound: number;
  mergedCount: number;
  removedCount: number;
}

