/** Safe diagnostics: operation names come from the caller, never an underlying error. */
export class QualificationTimeoutError extends Error {
  constructor(readonly operation: string, timeoutMs: number, interrupted = false) {
    super(`qualification ${operation} ${interrupted ? 'interrupted by deadline' : `exceeded ${timeoutMs}ms`}`);
    this.name = 'QualificationTimeoutError';
  }
}

/** Race the operation itself: an abort signal alone cannot interrupt filesystem promises. */
export async function withQualificationTimeout<T>(
  timeoutMs: number,
  operation: (signal: AbortSignal) => T | Promise<T>,
  name = 'execution',
  parent?: AbortSignal,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort = (): void => undefined;
  try {
    return await Promise.race([
      new Promise<never>((_resolve, reject) => {
        const stop = (interrupted = false) => {
          const error = new QualificationTimeoutError(name, timeoutMs, interrupted);
          reject(error);
          controller.abort(error);
        };
        onAbort = () => stop(true);
        if (parent?.aborted) onAbort();
        else {
          parent?.addEventListener('abort', onAbort, { once: true });
          timer = setTimeout(stop, timeoutMs);
        }
      }),
      Promise.resolve().then(() => {
        controller.signal.throwIfAborted();
        return operation(controller.signal);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    parent?.removeEventListener('abort', onAbort);
  }
}

export function boundedQualificationInteger(value: number | undefined, fallback: number, minimum: number, maximum: number): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`qualification bound must be an integer in [${minimum}, ${maximum}]`);
  }
  return value;
}
