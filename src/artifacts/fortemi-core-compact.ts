import type { AiwgFortemiIndexExport } from './browser-export.js';

/** Package storage format only; Fortemi consumers still receive the v2 export. */
export const COMPACT_PREBUILT_SCHEMA = 'aiwg.fortemi.prebuilt.export.v3';
export const LEGACY_PREBUILT_SCHEMA = 'aiwg.fortemi.index.export.v2';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export interface CompactPrebuiltExport {
  schema_version: typeof COMPACT_PREBUILT_SCHEMA;
  generated_at: string;
  source: AiwgFortemiIndexExport['source'];
  strings: string[];
  items: Json[];
}

export function isPrebuiltExportSchema(value: unknown): boolean {
  return value === LEGACY_PREBUILT_SCHEMA || value === COMPACT_PREBUILT_SCHEMA;
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Intern repeated string values, including paths, concepts and description text.
 * Keep property names and all non-string values intact. Only intern when the
 * table entry plus references is smaller, using a conservative reference cost.
 * Sorting the table makes output independent of object property traversal order.
 */
export function compactPrebuiltExport(exported: AiwgFortemiIndexExport): CompactPrebuiltExport {
  if (exported.schema_version !== LEGACY_PREBUILT_SCHEMA) throw new Error('Compaction requires a v2 export');
  const items = JSON.parse(JSON.stringify(exported.items)) as Json[];
  const counts = new Map<string, number>();
  function count(value: Json): void {
    if (typeof value === 'string') counts.set(value, (counts.get(value) ?? 0) + 1);
    else if (value && typeof value === 'object') Object.values(value).forEach(count);
  }
  count(items);
  const referenceBytes = Buffer.byteLength(JSON.stringify({ $s: counts.size }));
  const strings = [...counts].filter(([value, uses]) => {
    const bytes = Buffer.byteLength(JSON.stringify(value));
    return uses > 1 && (bytes - referenceBytes) * uses > bytes + 1;
  }).map(([value]) => value).sort();
  const indexes = new Map(strings.map((value, index) => [value, index]));
  function encode(value: Json): Json {
    if (typeof value === 'string' && indexes.has(value)) return { $s: indexes.get(value)! };
    if (Array.isArray(value)) return value.map(encode);
    if (value && typeof value === 'object') {
      const fields = Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, encode(entry)]));
      // Escape literal marker keys in arbitrary retained script/frontmatter data.
      return '$s' in value || '$o' in value ? { $o: fields } : fields;
    }
    return value;
  }
  return { ...exported, schema_version: COMPACT_PREBUILT_SCHEMA, strings, items: items.map(encode) };
}

/** Transition reader: expand package v3 or accept the previous v2 shape.
 * Resolve references into independent objects so callers never share mutable
 * records through the dictionary. Invalid references fail before querying.
 */
export function readPrebuiltExport(value: unknown): AiwgFortemiIndexExport {
  if (!object(value)) throw new Error('Fortemi export must be an object');
  if (value.schema_version !== COMPACT_PREBUILT_SCHEMA) return value as unknown as AiwgFortemiIndexExport;
  if (!Array.isArray(value.strings) || !value.strings.every(entry => typeof entry === 'string')
    || !Array.isArray(value.items)) throw new Error('Invalid compact Fortemi export tables');
  const strings = value.strings as string[];
  function fields(record: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(Object.entries(record).map(([key, entry]) => [key, decode(entry)]));
  }
  function decode(entry: unknown): unknown {
    if (Array.isArray(entry)) return entry.map(decode);
    if (!object(entry)) return entry;
    if ('$s' in entry) {
      const index = entry.$s;
      if (Object.keys(entry).length !== 1 || typeof index !== 'number' || !Number.isSafeInteger(index)
        || index < 0 || index >= strings.length) throw new Error('Invalid compact Fortemi string reference');
      return strings[index];
    }
    if ('$o' in entry) {
      if (Object.keys(entry).length !== 1 || !object(entry.$o)) throw new Error('Invalid compact Fortemi literal object');
      return fields(entry.$o);
    }
    return fields(entry);
  }
  const { strings: _strings, ...header } = value;
  return { ...header, schema_version: LEGACY_PREBUILT_SCHEMA, items: value.items.map(decode) } as unknown as AiwgFortemiIndexExport;
}
