// Bounded strict JSON: reject duplicate/prototype members, unsafe integers and invalid UTF-8.
import { refuse } from './errors.mjs';
export function parseProtectedJson(bytes, maxBytes = 1024 * 1024) {
  if (bytes.length > maxBytes) refuse('REGISTRY_SIZE_LIMIT');
  let raw;
  try { raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { refuse('REGISTRY_JSON_INVALID'); }
  let at = 0;
  const invalid = () => refuse('REGISTRY_JSON_INVALID');
  const ws = () => { while (/[\t\r\n ]/.test(raw[at] ?? '\0')) at++; };
  const string = () => {
    const start = at++;
    while (at < raw.length) {
      if (raw[at] === '\\') { at += 2; continue; }
      if (raw[at++] === '"') { try { return JSON.parse(raw.slice(start, at)); } catch { invalid(); } }
    }
    invalid();
  };
  const value = depth => {
    if (depth > 32) refuse('REGISTRY_DEPTH_LIMIT');
    ws();
    const c = raw[at];
    if (c === '"') return string();
    if (c === '{' || c === '[') {
      at++; ws();
      const object = c === '{';
      const out = object ? {} : [];
      const end = object ? '}' : ']';
      if (raw[at] === end) { at++; return out; }
      for (;;) {
        ws();
        let key;
        if (object) {
          if (raw[at] !== '"') invalid();
          key = string(); ws();
          if (['__proto__', 'prototype', 'constructor'].includes(key) || Object.hasOwn(out, key) || raw[at++] !== ':') invalid();
        }
        const next = value(depth + 1);
        if (object) out[key] = next; else out.push(next);
        ws();
        if (raw[at] === end) { at++; return out; }
        if (raw[at++] !== ',') invalid();
      }
    }
    const match = /^(?:true|false|null|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)/.exec(raw.slice(at));
    if (!match) invalid();
    at += match[0].length;
    const out = JSON.parse(match[0]);
    if (typeof out === 'number' && (!Number.isFinite(out) || !Number.isSafeInteger(out))) invalid();
    return out;
  };
  const result = value(0); ws();
  if (at !== raw.length) invalid();
  return result;
}
export function canonicalBytes(value) {
  const encode = x => x && typeof x === 'object'
    ? Array.isArray(x) ? `[${x.map(encode).join(',')}]`
      : `{${Object.keys(x).sort().map(k => `${JSON.stringify(k)}:${encode(x[k])}`).join(',')}}`
    : JSON.stringify(x);
  const bytes = Buffer.from(`${encode(value)}\n`);
  parseProtectedJson(bytes);
  return bytes;
}
