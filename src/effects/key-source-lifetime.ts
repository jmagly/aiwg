// One monotonic deadline bounds source work and tears down helpers on cancellation.
import { performance } from 'node:perf_hooks';
import { sourceFailure } from './key-source-errors.js';
export class SourceLifetime {
  readonly controller = new AbortController();
  readonly started = performance.now();
  readonly end: number;
  readonly readEnd: number;
  private readonly cancel: () => void;
  private readonly timer: ReturnType<typeof setTimeout>;
  private closed = false;
  private timedOut = false;
  constructor(readonly signal?: AbortSignal, totalMs = 60_000, readMs = 2000) {
    this.end = this.started + Math.max(1, Math.min(60_000, totalMs));
    this.readEnd = Math.min(this.end - Math.min(2000, totalMs / 4), this.started + readMs);
    this.cancel = () => this.controller.abort();
    signal?.addEventListener('abort', this.cancel, { once: true });
    if (signal?.aborted) this.cancel();
    this.timer = setTimeout(() => { this.timedOut = true; this.cancel(); }, Math.max(1, this.end - performance.now()));
    this.timer.unref();
  }
  get remaining() { return Math.max(0, this.end - performance.now()); }
  check(read = false) {
    if (this.timedOut || performance.now() >= (read ? this.readEnd : this.end)) throw sourceFailure('timed-out');
    if (this.closed || this.controller.signal.aborted) throw sourceFailure('cancelled');
  }
  async run<T>(work: () => Promise<T>, read = true, end = read ? this.readEnd : this.end): Promise<T> {
    this.check(read);
    if (performance.now() >= end) throw sourceFailure('timed-out');
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancel = () => {};
    try {
      const result = await Promise.race([work(), new Promise<never>((_, reject) => {
        timer = setTimeout(() => { this.timedOut = true; reject(sourceFailure('timed-out')); this.controller.abort(); },
          Math.max(1, end - performance.now()));
        cancel = () => reject(sourceFailure(this.timedOut ? 'timed-out' : 'cancelled'));
        this.controller.signal.addEventListener('abort', cancel, { once: true });
        if (this.controller.signal.aborted) cancel();
      })]);
      this.check(read);
      if (performance.now() >= end) throw sourceFailure('timed-out');
      return result;
    } finally { clearTimeout(timer); this.controller.signal.removeEventListener('abort', cancel); }
  }
  close() { this.closed = true; clearTimeout(this.timer); this.signal?.removeEventListener('abort', this.cancel); this.controller.abort(); }
}
