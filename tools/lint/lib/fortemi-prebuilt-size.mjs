// Measure the shipped representation, not the expanded runtime projection.
const bytes = value => Buffer.byteLength(JSON.stringify(value));

export function measurePrebuiltSize(stored, expanded) {
  const fields = {};
  const bundles = {};
  for (const [index, item] of stored.items.entries()) {
    const sourcePath = expanded.items[index].source.path;
    const bundle = sourcePath.match(/^agentic\/code\/(addons|frameworks|extensions|plugins)\/([^/]+)/)?.slice(1).join('/')
      ?? sourcePath.match(/^docs\/(addons|frameworks|extensions)\/([^/]+)\//)?.slice(1).join('/')
      ?? (sourcePath.startsWith('agentic/code/') ? `core/${sourcePath.split('/')[2]}` : sourcePath.split('/')[0]);
    const row = bundles[bundle] ??= { items: 0, bytes: 0, maxItemBytes: 0, fields: {} };
    const size = bytes(item);
    row.items++;
    row.bytes += size;
    row.maxItemBytes = Math.max(row.maxItemBytes, size);
    for (const [key, value] of Object.entries(item)) {
      // Include key/colon bytes; item braces and separating commas are overhead.
      const fieldBytes = bytes({ [key]: value }) - 2;
      fields[key] = (fields[key] ?? 0) + fieldBytes;
      row.fields[key] = (row.fields[key] ?? 0) + fieldBytes;
    }
  }
  for (const row of Object.values(bundles)) row.bytesPerItem = Math.round(row.bytes / row.items);
  return { items: stored.items.length, bytes: bytes(stored), fields, bundles,
    sharedTableBytes: stored.strings ? bytes(stored.strings) : 0 };
}

export function reportPrebuiltSize(stored, expanded) {
  const report = measurePrebuiltSize(stored, expanded);
  console.log(`Prebuilt size: ${report.bytes} JSON bytes, ${report.items} items, shared string table ${report.sharedTableBytes} bytes`);
  console.log('Field bytes (item keys and values; shared table reported separately):');
  for (const [field, size] of Object.entries(report.fields).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${field}: ${size}`);
  }
  console.log('Bundle item bytes (shared table excluded):');
  for (const [bundle, row] of Object.entries(report.bundles).sort(([a], [b]) => a.localeCompare(b))) {
    console.log(`  ${bundle}: ${row.items} items, ${row.bytes} bytes, ${row.bytesPerItem} bytes/item, max ${row.maxItemBytes}; fields=${JSON.stringify(row.fields)}`);
  }
  return report;
}
