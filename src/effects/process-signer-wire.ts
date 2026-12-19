// Bounded JSON tokenizer for the untrusted signer channel, before JSON.parse.
export const PROCESS_SIGNER_ERRORS = Object.freeze(['CANCELLED', 'INTERACTION_REQUIRED', 'PIN_INVALID', 'PIN_LOCKED',
  'DEVICE_MISSING', 'DENIED', 'TIMEOUT', 'UNAVAILABLE', 'KEY_MISMATCH', 'MESSAGE_TOO_LARGE',
  'UNSUPPORTED_ALGORITHM', 'INVALID_REQUEST', 'INTERNAL'] as const);
export function parseSignerLine(bytes: Uint8Array): any {
  const bad = (): never => { throw new Error('PROCESS_SIGNER_MALFORMED'); };
  if (bytes.length > 65536 || !bytes.length) bad();
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { return bad(); }
  if (text.charCodeAt(0) === 0xfeff) bad();
  let i = 0;
  const whitespace = () => { while (/[ \t\r\n]/.test(text[i] ?? '\0')) i++; };
  const string = (): string => {
    if (text[i++] !== '"') return bad();
    let value = '';
    while (i < text.length) {
      const c = text[i++];
      if (c === '"') return value;
      if (c.charCodeAt(0) < 32) bad();
      if (c !== '\\') { value += c; continue; }
      const escape = text[i++];
      const escapes: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
      if (escape === 'u') {
        const hex = text.slice(i, i + 4);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) bad();
        value += String.fromCharCode(parseInt(hex, 16)); i += 4;
      } else if (Object.hasOwn(escapes, escape)) value += escapes[escape];
      else bad();
    }
    return bad();
  };
  const value = (depth: number, field?: string): void => {
    whitespace();
    const c = text[i];
    if (c === '{' || c === '[') {
      if (depth >= 8) bad();
      i++; whitespace();
      const end = c === '{' ? '}' : ']';
      const keys = new Set<string>();
      if (text[i] === end) { i++; return; }
      while (true) {
        let key: string | undefined;
        if (c === '{') {
          key = string();
          if (keys.has(key) || ['__proto__', 'prototype', 'constructor'].includes(key)) bad();
          keys.add(key); whitespace(); if (text[i++] !== ':') bad();
        }
        value(depth + 1, key); whitespace();
        if (text[i] === end) { i++; return; }
        if (text[i++] !== ',') bad();
        whitespace();
      }
    }
    if (c === '"') { string(); return; }
    for (const literal of ['true', 'false', 'null']) if (text.startsWith(literal, i)) { i += literal.length; return; }
    const number = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(text.slice(i));
    if (!number || !Number.isFinite(Number(number[0]))) bad();
    if (field && ['v', 'maxMessageBytes'].includes(field) && !/^(?:0|[1-9][0-9]*)$/.test(number![0])) bad();
    i += number![0].length;
  };
  value(0); whitespace();
  if (i !== text.length) bad();
  try { return JSON.parse(text); } catch { return bad(); }
}
export function closedSignerObject(value: any, keys: string[]): boolean {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
export function signerBase64(value: unknown, size: number): Buffer {
  if (typeof value !== 'string') throw new Error('PROCESS_SIGNER_MALFORMED');
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length !== size || bytes.toString('base64') !== value) throw new Error('PROCESS_SIGNER_MALFORMED');
  return bytes;
}
