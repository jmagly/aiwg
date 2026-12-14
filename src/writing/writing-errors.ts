// Carry controlled validation diagnostics without exposing exception payloads.
import { redactText } from '../governance/redaction.js';

export interface WritingDiagnostic {
  code: string;
  reason: string;
  field: string;
  message: string;
  referenceId?: string;
}

/** Only schema-valid, non-sensitive identifiers may enter a public diagnostic. */
export function diagnosticId(value: unknown): string | undefined {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,119}$/.test(value)
    && redactText(value).sensitivity === 'none' ? value : undefined;
}

export class WritingValidationError extends Error {
  constructor(readonly diagnostics: WritingDiagnostic[], label = 'Writing requires review') {
    super(`${label}: ${diagnostics.map(d => `${d.code}/${d.reason} (${d.field}${d.referenceId ? `; id=${d.referenceId}` : ''}): ${d.message}`).join('; ')} Source text is omitted; any completed canonical artifacts remain available.`);
    this.name = 'WritingValidationError';
  }
}

export function writingFailure(reason: string, field: string, message: string, referenceId?: string): WritingValidationError {
  const safeId = diagnosticId(referenceId);
  return new WritingValidationError([{ code: 'validation', reason, field, message, ...(safeId ? { referenceId: safeId } : {}) }]);
}

/** Known filesystem and JSON failures get a field, never the OS/parser message. */
export async function writingStep<T>(field: string, action: () => T | Promise<T>): Promise<T> {
  try { return await action(); }
  catch (error) {
    if (error instanceof WritingValidationError) throw error;
    if (error instanceof SyntaxError) throw writingFailure('invalid-json', field, 'Invalid JSON.');
    const errno = (error as NodeJS.ErrnoException)?.code;
    const reasons: Record<string, string> = {
      ENOENT: 'file-not-found', EEXIST: 'destination-exists', EACCES: 'permission-denied', EPERM: 'permission-denied',
      EISDIR: 'expected-file', ENOTDIR: 'expected-directory', ENOSPC: 'storage-full', EROFS: 'read-only-filesystem',
      ELOOP: 'symlink-loop', ENAMETOOLONG: 'path-too-long', ERR_INVALID_ARG_VALUE: 'invalid-file-path',
      EIO: 'io-error', EMFILE: 'file-limit-exceeded', ENFILE: 'file-limit-exceeded', EBUSY: 'file-busy',
    };
    if (errno && reasons[errno]) throw writingFailure(reasons[errno], field, 'File operation failed.');
    throw error;
  }
}
