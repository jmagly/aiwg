import { sensitivityDigest, SensitivityContractError } from './contract.js';
import type { JsonValue } from '../types.js';
import type { SensitivityChange } from './types.js';

export function applyChanges<T>(target: T, changes: readonly SensitivityChange[]): T {
  for (const change of changes) setPointer(target, change.path, structuredClone(change.value));
  return target;
}

function setPointer(root: unknown, pointer: string, value: JsonValue): void {
  const parts = pointer.split('/').slice(1).map(part => part.replace(/~1/g, '/').replace(/~0/g, '~'));
  if (!parts.length) throw new SensitivityContractError('root replacement is not supported');
  let current: any = root;
  for (const part of parts.slice(0, -1)) {
    assertSafePointerSegment(part);
    if (!current || typeof current !== 'object' || !Object.hasOwn(current, part)) {
      throw new SensitivityContractError(`sensitivity path ${pointer} is not structurally present`);
    }
    current = current[part];
  }
  assertSafePointerSegment(parts[parts.length - 1]!);
  if (!current || typeof current !== 'object') throw new SensitivityContractError(`sensitivity path ${pointer} is not structurally present`);
  current[parts[parts.length - 1]!] = value;
}

export function assertPointerTarget(root: unknown, pointer: string): void {
  const parts = pointer.split('/').slice(1).map(part => part.replace(/~1/g, '/').replace(/~0/g, '~'));
  if (!parts.length) throw new SensitivityContractError('root replacement is not supported');
  let current: unknown = root;
  for (const part of parts.slice(0, -1)) {
    assertSafePointerSegment(part);
    if (!current || typeof current !== 'object' || !Object.hasOwn(current, part)) {
      throw new SensitivityContractError(`sensitivity path ${pointer} is not structurally present`);
    }
    current = (current as Record<string, unknown>)[part];
  }
  assertSafePointerSegment(parts[parts.length - 1]!);
  if (!current || typeof current !== 'object') throw new SensitivityContractError(`sensitivity path ${pointer} is not structurally present`);
}

function assertSafePointerSegment(segment: string): void {
  if (segment === '__proto__' || segment === 'constructor' || segment === 'prototype') {
    throw new SensitivityContractError(`sensitivity path segment ${segment} is prohibited`);
  }
}

export function isNoChange(root: unknown, changes: readonly SensitivityChange[]): boolean {
  const before = sensitivityDigest(root);
  const copy = structuredClone(root);
  const normalized = changes.map(change => ({ path: change.path, value: change.value }));
  applyChanges(copy, normalized);
  return sensitivityDigest(copy) === before;
}

export function changeIsEffective(root: unknown, change: SensitivityChange): boolean {
  const current = getPointer(root, change.path);
  return current === POINTER_MISSING || sensitivityDigest(current) !== sensitivityDigest(change.value);
}

const POINTER_MISSING = Symbol('pointer-missing');

function getPointer(root: unknown, pointer: string): unknown | typeof POINTER_MISSING {
  const parts = pointer.split('/').slice(1).map(part => part.replace(/~1/g, '/').replace(/~0/g, '~'));
  let current: unknown = root;
  for (const part of parts) {
    if (!current || typeof current !== 'object' || !Object.hasOwn(current, part)) return POINTER_MISSING;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

