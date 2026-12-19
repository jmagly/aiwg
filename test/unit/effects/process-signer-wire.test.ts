// T07: reject ambiguous JSON before parsing and enforce the closed wire vocabulary.
import { expect, it } from 'vitest';
import { parseSignerLine, signerBase64, closedSignerObject } from '../../../src/effects/process-signer-wire.js';
const parse = (value: string) => parseSignerLine(Buffer.from(value));
it.each([
  '{"x":1,"x":2}', '{"x":1,"\\u0078":2}', '{"\\u0078":1,"x":2}',
  '{"__proto__":1}', '{"constr\\u0075ctor":1}', '{"prototype":1}',
  '{"n":NaN}', '{"n":Infinity}', '{"n":-Infinity}', '{"n":1e999}', '{"n":01}',
  '{"n":1.}', '{"n":+1}', '{"n":1e}', '{"n":--1}', '{"x":"\\x20"}', '{"x":"\\u001"}',
  '{"x":"\n"}', '{"x":"unfinished}', '{"x":true,}', '[1,]', 'null false', '{}{}', '', '  ', '\ufeff{}',
  '{"x":' + '['.repeat(8) + '0' + ']'.repeat(8) + '}',
])('rejects malformed tokenizer input %j', input => { expect(() => parse(input)).toThrow('MALFORMED'); });
it('accepts bounded JSON grammar including escaped names and finite numbers', () => {
  expect(parse('{"x":[null,true,false,-0,1e2,"\\u0078\\n\\t\\b\\f\\r\\/\\\\\\\""]}')).toEqual({ x: [null, true, false, -0, 100, 'x\n\t\b\f\r/\\"'] });
  expect(parse('['.repeat(8) + '0' + ']'.repeat(8))).toBeDefined();
});
it('rejects bad UTF-8, oversize, bad base64 and unknown object members', () => {
  expect(() => parseSignerLine(Buffer.from([0xc0, 0xaf]))).toThrow('MALFORMED');
  expect(() => parseSignerLine(Buffer.alloc(65537, 32))).toThrow('MALFORMED');
  for (const value of ['AA', 'AA==\n', 'AB==', 'AA===', 1]) expect(() => signerBase64(value, 1)).toThrow('MALFORMED');
  expect(signerBase64('AA==', 1)).toEqual(Buffer.from([0]));
  expect(closedSignerObject({ v: 1, extra: true }, ['v'])).toBe(false);
});

it.each(['v', 'maxMessageBytes'])('requires canonical integer tokens for %s', field => {
  for (const token of ['1.0', '1e0', '01', '-0', '-1', '1E+0'])
    expect(() => parse(`{"${field}":${token}}`)).toThrow('MALFORMED');
  expect(parse(`{"${field}":1024}`)).toEqual({ [field]: 1024 });
});
