import { createHash } from 'node:crypto';
import { isPrebuiltExportSchema, readPrebuiltExport } from '../artifacts/fortemi-core-compact.js';

type JsonRecord = Record<string, unknown>;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function parseJson(bytes: Uint8Array, label: string): unknown {
  try {
    return JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch (error) {
    throw new Error(`${label} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function validateFortemiFiles(
  manifestBytes: Uint8Array,
  exportBytes: Uint8Array,
): void {
  const manifest = parseJson(manifestBytes, "Fortemi Core manifest");
  if (!isRecord(manifest) || manifest.schema_version !== "aiwg.fortemi.prebuilt.v1") {
    throw new Error("Fortemi Core manifest has an unsupported schema_version");
  }
  if (manifest.backend !== "fortemi-core" || manifest.graph !== "framework") {
    throw new Error("Fortemi Core manifest backend or graph is invalid");
  }
  if (manifest.export_path !== "aiwg-fortemi-index-v2.json" || !isPrebuiltExportSchema(manifest.export_schema_version)) {
    throw new Error("Fortemi Core manifest export path or schema is invalid");
  }
  if (typeof manifest.export_checksum !== "string" || !SHA256_PATTERN.test(manifest.export_checksum)) {
    throw new Error("Fortemi Core manifest export checksum is invalid");
  }
  if (!Number.isSafeInteger(manifest.item_count) || (manifest.item_count as number) < 1) {
    throw new Error("Fortemi Core manifest item_count is invalid");
  }
  if (sha256(exportBytes) !== manifest.export_checksum) {
    throw new Error("Fortemi Core export checksum does not match its nested manifest");
  }

  const rawExport = parseJson(exportBytes, "Fortemi Core index export");
  if (!isRecord(rawExport) || rawExport.schema_version !== manifest.export_schema_version) {
    throw new Error("Fortemi Core index export has an unsupported schema_version");
  }
  const exported = readPrebuiltExport(rawExport);
  if (!isRecord(exported.source) || exported.source.graph !== "framework") {
    throw new Error("Fortemi Core index export graph is invalid");
  }
  if (!Array.isArray(exported.items) || exported.items.length !== manifest.item_count) {
    throw new Error("Fortemi Core index export item count does not match its nested manifest");
  }
  if (exported.items.some((item) => isRecord(item) && Array.isArray(item.chunks) && item.chunks.length > 0)) {
    throw new Error("Fortemi Core CLI index must not contain discovery/search chunks");
  }
}

