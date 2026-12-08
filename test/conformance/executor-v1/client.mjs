/**
 * Executor Conformance Client
 *
 * Abstracts REST + WS access for an executor under test.
 *
 * In fixture mode (default): replays recorded fixtures from
 *   test/conformance/executor-v1/fixtures/ via in-process registry calls.
 *   No network I/O — deterministic, CI-safe.
 *
 * In live mode (AIWG_CONFORMANCE_LIVE=1): uses globalThis.fetch and the
 *   `ws` package against the target executor's transport_endpoints.
 *
 * Same surface for both modes so test bodies do not branch.
 *
 * @see docs/contracts/conformance.md
 * @see schemas/executor-v1.json
 */

import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { fileURLToPath } from 'url';
import { dirname, join, resolve as resolvePath } from 'path';
import { readFileSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { createHash } from 'crypto';
import EventEmitter from 'events';

const __filename = fileURLToPath(import.meta.url);
const __dirname  = dirname(__filename);
const PROJECT_ROOT = resolvePath(__dirname, '..', '..', '..');

// Schema tooling is required evidence: initialization or compilation failure
// aborts the test instead of turning unavailable validation into acceptance.
export function createSchemaValidator(schema) {
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  addFormats(ajv);
  // The pinned executor contract uses this legacy dialect URI without /schema.
  // Resolve it to the bundled 2020-12 meta-schema; schema validation stays enabled.
  ajv.addMetaSchema(ajv.getSchema('https://json-schema.org/draft/2020-12/schema').schema,
    'https://json-schema.org/draft/2020-12');
  ajv.addSchema(schema, 'executor.aiwg.io/v1');
  return (schemaRef, data) => {
    const validate = ajv.compile({ $ref: schemaRef });
    const valid = validate(data);
    return { valid, errors: valid ? '' : JSON.stringify(validate.errors ?? []) };
  };
}

const executorSchema = JSON.parse(readFileSync(join(PROJECT_ROOT, 'schemas', 'executor-v1.json'), 'utf8'));
export const validateSchema = createSchemaValidator(executorSchema);

// Reviewed values are committed independently of the bytes being checked.
export const reviewedFixtureHashes = Object.freeze(JSON.parse(
  readFileSync(join(__dirname, 'fixtures', 'reviewed-sha256.json'), 'utf8')
));

/**
 * Strip fixture annotation keys (those prefixed with `_`) from an object,
 * returning a shallow copy suitable for schema validation.
 * Recurses into plain-object values and array elements.
 */
export function stripAnnotations(obj) {
  if (Array.isArray(obj)) return obj.map(stripAnnotations);
  if (obj === null || typeof obj !== 'object') return obj;
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k.startsWith('_')) continue;
    out[k] = stripAnnotations(v);
  }
  return out;
}

// ── Fixture integrity hashing ──

/**
 * Compute a SHA-256 hash of the fixture files for drift detection.
 * Compare with reviewedFixtureHashes to detect changes made before the run.
 */
export function hashFixture(fixtureName) {
  const fixturePath = join(__dirname, 'fixtures', `${fixtureName}.json`);
  const content = readFileSync(fixturePath, 'utf-8');
  return createHash('sha256').update(content).digest('hex');
}

export function loadFixture(fixtureName) {
  const fixturePath = join(__dirname, 'fixtures', `${fixtureName}.json`);
  // Runtime replay receives wire payloads, not the corpus's schema annotations.
  // Integrity hashes above still cover the original, reviewed fixture bytes.
  return stripAnnotations(JSON.parse(readFileSync(fixturePath, 'utf-8')));
}

// ── ExecutorRegistry shim for fixture mode ──

const originalIdentityStore = process.env.AIWG_EXECUTOR_IDENTITY_STORE;
const registryStateDirs = [];
process.once('exit', () => {
  for (const stateDir of registryStateDirs) rmSync(stateDir, { recursive: true, force: true });
  if (originalIdentityStore === undefined) delete process.env.AIWG_EXECUTOR_IDENTITY_STORE;
  else process.env.AIWG_EXECUTOR_IDENTITY_STORE = originalIdentityStore;
});

/**
 * Create a fresh ExecutorRegistry instance loaded from source.
 * Used in fixture mode to drive the AIWG-side dispatch path without
 * starting a real HTTP/WS server.
 */
export async function createRegistryForTest() {
  const registryPath = join(PROJECT_ROOT, 'dist', 'src', 'serve', 'executor-registry.js');
  const mod = await import(`file://${registryPath}`);
  // Independent fixture registries must not reclaim identities from other tests
  // or from a developer's running executor. Reconnects within a fixture still
  // use the same store and must present the credential issued by that registry.
  const stateDir = mkdtempSync(join(tmpdir(), 'executor-conformance-'));
  registryStateDirs.push(stateDir);
  process.env.AIWG_EXECUTOR_IDENTITY_STORE = join(stateDir, 'identities.json');
  const registry = new mod.ExecutorRegistry(join(stateDir, 'host-identities.json'));
  const shutdown = registry.shutdown.bind(registry);
  registry.shutdown = () => {
    try { shutdown(); } finally { rmSync(stateDir, { recursive: true, force: true }); }
  };
  return { registry, mod };
}

// ── Fake WebSocket transport ──

/**
 * FakeWsConn — simulates a live WS connection for fixture-mode tests.
 *
 * The registry calls wsConn.send(data) when it wants to push a message
 * to the executor. We capture those sends so tests can inspect them.
 */
export class FakeWsConn extends EventEmitter {
  constructor() {
    super();
    this.readyState = 1; // OPEN
    this.sent = [];
  }

  send(data) {
    const parsed = typeof data === 'string' ? JSON.parse(data) : data;
    this.sent.push(parsed);
    this.emit('sent', parsed);
  }

  close(code, reason) {
    this.readyState = 3; // CLOSED
    this.emit('close', code, reason);
  }

  /** Simulate an inbound message from the executor */
  simulateMessage(data) {
    this.emit('message', typeof data === 'string' ? data : JSON.stringify(data));
  }
}

// ── Live-mode HTTP client ──

/**
 * Make an HTTP request against a live executor host.
 * Only used when AIWG_CONFORMANCE_LIVE=1.
 */
export async function liveRequest(baseUrl, { method, path, headers = {}, body } = {}) {
  const url = `${baseUrl}${path}`;
  const opts = {
    method: method ?? 'GET',
    headers: { 'Content-Type': 'application/json', ...headers },
  };
  if (body !== undefined) opts.body = JSON.stringify(body);

  const res = await fetch(url, opts);
  let resBody = null;
  try { resBody = await res.json(); } catch { resBody = null; }
  const resHeaders = {};
  res.headers.forEach((v, k) => { resHeaders[k] = v; });

  return {
    status: res.status,
    headers: resHeaders,
    body: resBody,
  };
}

// ── Execution mode detection ──

export const IS_LIVE_MODE = process.env.AIWG_CONFORMANCE_LIVE === '1';

export function getExecutorId() {
  return (
    process.env.AIWG_CONFORMANCE_EXECUTOR_ID ??
    // Parse from argv: --executor <id>
    (() => {
      const idx = process.argv.findIndex(a => a === '--executor');
      return idx !== -1 ? process.argv[idx + 1] : null;
    })() ??
    'fixture-executor'
  );
}
