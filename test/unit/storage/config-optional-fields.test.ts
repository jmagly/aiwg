import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { validateStorageConfig } from '../../../src/storage/config.js';

const cases = [
  [{ type: 'obsidian', vault: '/vault' }, 'folder', 'string'],
  [{ type: 'obsidian', vault: '/vault' }, 'useCli', 'boolean'],
  [{ type: 'logseq', graph: '/graph' }, 'apiUrl', 'string'],
  [{ type: 'logseq', graph: '/graph' }, 'apiTokenEnv', 'string'],
  [{ type: 'logseq', graph: '/graph' }, 'useApi', 'boolean'],
  [{ type: 'notion', parent: { pageId: 'page' } }, 'externalIdProperty', 'string'],
  [{ type: 'anythingllm', baseUrl: 'http://local', workspace: 'test' }, 'folder', 'string'],
  [{ type: 'fortemi' }, 'mcpServer', 'string'],
  [{ type: 'fortemi' }, 'scheme', 'string'],
  [{ type: 's3', bucket: 'test' }, 'prefix', 'string'],
  [{ type: 's3', bucket: 'test' }, 'region', 'string'],
  [{ type: 's3', bucket: 'test' }, 'endpoint', 'string'],
  [{ type: 'webdav', url: 'http://local' }, 'basePath', 'string'],
] as const;

const schemaAccepts = new Ajv2020({ strict: true, allErrors: true })
  .compile(JSON.parse(readFileSync('schemas/storage/storage.config.v1.schema.json', 'utf8')));
const document = (backend: object) => ({ version: '1', backends: { memory: backend } });

function validate(backend: object) {
  return validateStorageConfig(document(backend), 'test.config');
}

describe('optional backend fields (#4890)', () => {
  for (const [backend, field, type] of cases) {
    it.each((type === 'string' ? [false, 42, null, [], {}] : ['false', 0, null, [], {}]).map(value => [value]))(
      `rejects ${backend.type}.${field} = %j with source and field`, (value) => {
        expect(schemaAccepts(document({ ...backend, [field]: value }))).toBe(false);
        expect(() => validate({ ...backend, [field]: value }))
          .toThrow(`test.config: backends.memory.${field} must be a ${type === 'string' && field === 'apiTokenEnv' ? 'non-empty string' : type}`);
      },
    );
    it(`accepts omitted and valid ${backend.type}.${field}`, () => {
      expect(() => validate(backend)).not.toThrow();
      const values = type === 'boolean' ? [true, false] : field === 'apiTokenEnv' ? ['LOGSEQ_API_TOKEN'] : ['', 'value'];
      for (const value of values) {
        expect(schemaAccepts(document({ ...backend, [field]: value }))).toBe(true);
        expect(validate({ ...backend, [field]: value }).backends?.memory)
          .toEqual({ ...backend, [field]: value });
      }
    });
  }

  it.each(['invalid', false, 42, null, [], {}].map(value => [value]))('rejects WebDAV authMode %j', (authMode) => {
    expect(schemaAccepts(document({ type: 'webdav', url: 'http://local', authMode }))).toBe(false);
    expect(() => validate({ type: 'webdav', url: 'http://local', authMode }))
      .toThrow('test.config: backends.memory.authMode must be "basic", "digest", or "bearer"');
  });

  it.each(['basic', 'digest', 'bearer'])('accepts WebDAV authMode %s', (authMode) => {
    expect(() => validate({ type: 'webdav', url: 'http://local', authMode })).not.toThrow();
  });

  it.each(['pageId', 'databaseId'])('rejects a wrongly typed optional Notion parent.%s', (field) => {
    const other = field === 'pageId' ? 'databaseId' : 'pageId';
    expect(() => validate({ type: 'notion', parent: { [other]: 'valid', [field]: 42 } }))
      .toThrow(`test.config: backends.memory.parent.${field} must be a non-empty string`);
  });
});
