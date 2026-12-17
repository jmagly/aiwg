// Bounded, no-follow public authoring inputs and exclusive durable outputs.
import { constants, openSync, closeSync, fstatSync, lstatSync, readSync, writeSync, fsyncSync, unlinkSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { checkedAncestors } from '../effects/host-registry/files.mjs';

export const PUBLIC_LIMIT = 32 * 1024 * 1024;
export function readPublicFile(file: string, limit = PUBLIC_LIMIT): Buffer {
  const before = lstatSync(file);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > limit) throw new Error('Invalid bounded public input');
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const initial = fstatSync(fd);
    if (!initial.isFile() || initial.nlink !== 1 || initial.dev !== before.dev || initial.ino !== before.ino || initial.size > limit) throw new Error('Public input changed');
    const bytes = Buffer.alloc(initial.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (!count) break;
      length += count;
    }
    const after = fstatSync(fd), named = lstatSync(file);
    if (length !== initial.size || after.size !== initial.size || after.mtimeMs !== initial.mtimeMs
      || after.ctimeMs !== initial.ctimeMs || after.nlink !== 1 || named.ino !== initial.ino || named.dev !== initial.dev) throw new Error('Public input changed');
    return bytes.subarray(0, length);
  } finally { closeSync(fd); }
}

export function publishPublicFile(file: string, bytes: Uint8Array): void {
  if (file !== resolve(file)) throw new Error('Unsafe public output parent');
  const uid = process.getuid?.();
  // The host's protected traversal permits root-owned sticky temporary ancestors only for public staging.
  const check = () => {
    try { return uid === undefined ? () => {} : checkedAncestors(dirname(file), uid, undefined, true); }
    catch { throw new Error('Unsafe public output parent'); }
  };
  const checked = check();
  const recheck = () => { try { checked(); } catch { throw new Error('Public output parent changed'); } };
  recheck();
  const fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  let complete = false;
  try {
    let offset = 0;
    while (offset < bytes.length) offset += writeSync(fd, bytes, offset, bytes.length - offset);
    fsyncSync(fd);
    recheck();
    complete = true;
  } finally {
    closeSync(fd);
    if (!complete) unlinkSync(file);
  }
  const directory = openSync(dirname(file), constants.O_RDONLY | constants.O_DIRECTORY);
  try { fsyncSync(directory); } finally { closeSync(directory); }
}

// This parser intentionally does not print rejected contents or parser excerpts.
export function parsePublicJson(bytes: Uint8Array, limit = PUBLIC_LIMIT): unknown {
  if (bytes.length > limit) throw new Error('Public JSON size limit');
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw new Error('Invalid public UTF-8'); }
  let at = 0;
  const invalid = (): never => { throw new Error('Invalid public JSON'); };
  const ws = () => { while (/[\t\n\r ]/.test(text[at] ?? '\0')) at++; };
  const string = (publicKey = false): string => {
    const start = at++;
    while (at < text.length) {
      if (text[at] === '\\') { at += 2; continue; }
      if (text[at++] === '"') {
        try {
          const value: string = JSON.parse(text.slice(start, at));
          if ((publicKey ? /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/).test(value)
            || /[\ud800-\udfff]/u.test(value)) invalid();
          return value;
        } catch { return invalid(); }
      }
    }
    return invalid();
  };
  const value = (depth: number, field?: string): unknown => {
    if (depth > 32) return invalid();
    ws();
    const ch = text[at];
    if (ch === '"') return string(field === 'publicKey');
    if (ch === '{' || ch === '[') {
      const object = ch === '{', end = object ? '}' : ']';
      const output: Record<string, unknown> | unknown[] = object ? {} : [];
      at++; ws();
      if (text[at] === end) { at++; return output; }
      for (;;) {
        ws();
        let key = '';
        if (object) {
          if (text[at] !== '"') return invalid();
          key = string(); ws();
          if (['__proto__', 'prototype', 'constructor'].includes(key) || Object.hasOwn(output, key) || text[at++] !== ':') return invalid();
        }
        const item = value(depth + 1, key);
        if (object) (output as Record<string, unknown>)[key] = item;
        else (output as unknown[]).push(item);
        ws();
        if (text[at] === end) { at++; return output; }
        if (text[at++] !== ',') return invalid();
      }
    }
    const match = /^(?:true|false|null|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)/.exec(text.slice(at));
    if (!match) return invalid();
    at += match[0].length;
    const parsed: unknown = JSON.parse(match[0]);
    if (typeof parsed === 'number' && !Number.isSafeInteger(parsed)) return invalid();
    return parsed;
  };
  const parsed = value(0); ws();
  if (at !== text.length) invalid();
  return parsed;
}

export function utcDate(input: string): number {
  const time = Date.parse(input);
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(input) || !Number.isFinite(time)) throw new Error('Expected a real RFC3339 UTC Z date');
  const normalized = input.includes('.') ? input.replace(/\.(\d{1,3})Z$/, (_, digits: string) => `.${digits.padEnd(3, '0')}Z`) : input.replace('Z', '.000Z');
  if (new Date(time).toISOString() !== normalized) throw new Error('Expected a real RFC3339 UTC Z date');
  return time;
}
