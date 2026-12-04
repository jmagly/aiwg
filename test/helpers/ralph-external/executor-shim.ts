import { vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { ExecutorShim } from '../../../tools/ralph-external/executor-shim.mjs';

// ── Stub DaemonSupervisor ────────────────────────────────────────────────────

export class StubSupervisor extends EventEmitter {
  constructor() {
    super();
    this._running = new Map();
    this._queue   = [];
    this._counter = 0;
    this.killCalls = [];
  }

  submit(config) {
    const loopId = config.loopId ?? `loop-${++this._counter}`;
    this._running.set(loopId, { config, taskId: `task-${this._counter}`, pid: null });
    // Simulate async start
    queueMicrotask(() => {
      const entry = this._running.get(loopId);
      if (entry) entry.pid = 10000 + this._counter;
      this.emit('loop:started', { loopId, taskId: `task-${this._counter}` });
    });
    return { loopId };
  }

  cancel(loopId) {
    if (this._running.has(loopId)) {
      this._running.delete(loopId);
      return true;
    }
    return false;
  }

  killProcessGroup(loopId, signal) {
    this.killCalls.push({ loopId, signal });
  }

  completeLoop(loopId) {
    this._running.delete(loopId);
    this.emit('loop:completed', { loopId });
  }

  failLoop(loopId, error = 'test error', permanent = false) {
    this._running.delete(loopId);
    this.emit('loop:failed', { loopId, error, permanent });
  }

  async shutdown() { this._running.clear(); }

  status() {
    return {
      running: [],
      queued: [],
      concurrencyUsed: this._running.size,
      concurrencyMax: 4,
      queueDepth: 0,
      queueMax: 20,
      budgetUsed: 0,
      budgetLimit: 0,
      permanentlyFailed: [],
      circuitState: { state: 'closed' },
    };
  }
}

// ── Fake WS client ───────────────────────────────────────────────────────────

export class FakeWs extends EventEmitter {
  constructor() {
    super();
    this.readyState = 1; // OPEN
    this.sent = [];
  }
  send(data) {
    this.sent.push(typeof data === 'string' ? JSON.parse(data) : data);
  }
  close(code, reason) {
    this.readyState = 3;
    this.emit('close', code, reason);
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────────

export function makeShim(overrides = {}) {
  const supervisor = overrides.supervisor ?? new StubSupervisor();
  const shim = new ExecutorShim({
    supervisor,
    executorId:   'test-executor-uuid-1234',
    name:         'test-local-executor',
    version:      '1.0.0',
    restBase:     'http://127.0.0.1:8200',
    wsBase:       'ws://127.0.0.1:8200',
    aiwgServeUrl: 'http://127.0.0.1:7337',
    ...overrides,
  });
  return { shim, supervisor };
}

export function mockFetch(responses) {
  let idx = 0;
  vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
    const resp = responses[idx++] ?? { ok: true, status: 200, json: async () => ({}) };
    return {
      ok:   resp.ok ?? true,
      status: resp.status ?? 200,
      json: resp.json ?? (async () => resp.body ?? {}),
      text: resp.text ?? (async () => ''),
    };
  }));
}
