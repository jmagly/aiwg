import fs from "node:fs";
import { createHash } from "node:crypto";
import { selectPrebuiltRelations, type PrebuiltSelection } from './relations.js';
import { resolveFrameworkIndexRoot } from './framework-index-paths.js';
import type { GraphType, ArtifactIndex } from './types.js';
import type { FortemiCoreExportLoadResult, FortemiCoreVerifiedSourcePaths } from './fortemi-core-query-adapter.js';
import { consumeFortemiCoreExport, getFortemiCorePrebuiltStatus, getFortemiCoreSyncStatus } from './fortemi-core-sync.js';
import { loadGraphIndexFile } from './index-reader.js';
import { readPrebuiltExport, isPrebuiltExportSchema } from './fortemi-core-compact.js';

function readVerifiedRegularFile(
  pathname: string,
  expectedSize: number,
  expectedSha256: string,
  label: string,
): Buffer {
  if (!Number.isSafeInteger(expectedSize) || expectedSize < 0) {
    throw new Error(`${label} has an invalid signed size`);
  }
  const pathStat = fs.lstatSync(pathname);
  if (pathStat.isSymbolicLink() || !pathStat.isFile()) {
    throw new Error(`${label} must be a regular file and may not be a symlink`);
  }
  if (pathStat.size !== expectedSize) {
    throw new Error(`${label} size does not match the signed release descriptor`);
  }

  const noFollow = typeof fs.constants.O_NOFOLLOW === "number"
    ? fs.constants.O_NOFOLLOW
    : 0;
  const fd = fs.openSync(
    pathname,
    fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | noFollow,
  );
  try {
    const openedStat = fs.fstatSync(fd);
    if (!openedStat.isFile() || openedStat.size !== expectedSize) {
      throw new Error(`${label} changed before it could be read safely`);
    }
    const bytes = Buffer.alloc(expectedSize + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const count = fs.readSync(fd, bytes, offset, bytes.length - offset, null);
      if (count === 0) break;
      offset += count;
    }
    if (offset !== expectedSize) {
      throw new Error(`${label} changed size while being read`);
    }
    const verified = bytes.subarray(0, expectedSize);
    const digest = createHash("sha256").update(verified).digest("hex");
    if (digest !== expectedSha256) {
      throw new Error(`${label} does not match the signed release descriptor`);
    }
    return verified;
  } finally {
    fs.closeSync(fd);
  }
}

export function loadFortemiCoreExport(
  cwd: string,
  graph: GraphType = "project",
  sourcePaths?: FortemiCoreVerifiedSourcePaths,
  prebuiltSelection?: PrebuiltSelection,
): FortemiCoreExportLoadResult {
  if (sourcePaths) {
    try {
      const manifestBytes = readVerifiedRegularFile(
        sourcePaths.manifestPath,
        sourcePaths.manifestSize,
        sourcePaths.manifestSha256,
        "Verified Fortemi Core manifest",
      );
      const exportBytes = readVerifiedRegularFile(
        sourcePaths.exportPath,
        sourcePaths.exportSize,
        sourcePaths.exportSha256,
        "Verified Fortemi Core export",
      );
      const manifestSha256 = createHash("sha256").update(manifestBytes).digest("hex");
      const exportSha256 = createHash("sha256").update(exportBytes).digest("hex");
      if (
        manifestSha256 !== sourcePaths.manifestSha256 ||
        exportSha256 !== sourcePaths.exportSha256
      ) {
        return { reason: "Verified Fortemi Core source bytes do not match the signed release descriptor." };
      }
      const manifest = JSON.parse(
        manifestBytes.toString("utf-8"),
      ) as Record<string, unknown>;
      const raw = JSON.parse(exportBytes.toString("utf-8"));
      const exported = readPrebuiltExport(raw);
      if (
        manifest.schema_version !== "aiwg.fortemi.prebuilt.v1" ||
        manifest.backend !== "fortemi-core" ||
        manifest.graph !== graph ||
        manifest.export_path !== "aiwg-fortemi-index-v2.json" ||
        !isPrebuiltExportSchema(manifest.export_schema_version)
      ) {
        return { reason: "Verified Fortemi Core source manifest is incompatible with the requested graph." };
      }
      if (
        manifest.export_checksum !== exportSha256 ||
        raw.schema_version !== manifest.export_schema_version ||
        exported.source?.graph !== graph ||
        !Array.isArray(exported.items) ||
        manifest.item_count !== exported.items.length
      ) {
        return { reason: "Verified Fortemi Core source export does not match its manifest." };
      }
      return { exported };
    } catch (err) {
      return {
        reason: `Verified Fortemi Core source could not be read: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
  // A content-validated shipped corpus does not need the source metadata index.
  // This also avoids preferring a much larger locally materialized text cache.
  if (graph === 'framework' && (prebuiltSelection ?? selectPrebuiltRelations(cwd)).reader) {
    const prebuilt = getFortemiCorePrebuiltStatus(graph, resolveFrameworkIndexRoot(cwd));
    if (prebuilt.built && !prebuilt.stale) {
      return { exported: consumeFortemiCoreExport(prebuilt.exportPath, prebuilt.exportChecksum) };
    }
  }
  let status = getFortemiCoreSyncStatus(cwd, graph);
  // The packaged framework index is a bootstrap fallback for an absent shared
  // cache. Once a shared cache exists, its stale state proves that the local
  // source index is newer; silently replacing it with an older packaged index
  // would hide newly authored capabilities.
  if ((!status.optedIn || !status.built) && !status.stale && graph === "framework") {
    const prebuilt = getFortemiCorePrebuiltStatus(graph);
    if (prebuilt.optedIn && prebuilt.built && !prebuilt.stale) {
      status = prebuilt;
    }
  }
  // A packaged bootstrap cache can also predate a source checkout's index.
  // Validate it against the same current data as the shared cache before use.
  if (status.source === "prebuilt") {
    const current = loadGraphIndexFile<ArtifactIndex>(cwd, "metadata.json", graph);
    if (
      current &&
      Date.parse(current.builtAt) > Date.parse(status.sourceIndexBuiltAt ?? status.generatedAt ?? "")
    ) {
      status = {
        ...status,
        stale: true,
        sourceIndexNewer: true,
        reason: "source index is newer than the Fortemi Core static cache",
      };
    }
  }
  if (!status.optedIn) {
    return {
      reason: `Fortemi Core static index is not materialized for graph '${graph}'. Run 'aiwg index sync${graph === "project" ? "" : ` --graph ${graph}`}' first, or pass '--backend local' to use the legacy local index.`,
    };
  }
  if (!status.built || status.stale) {
    return {
      ...(status.sourceIndexNewer ? { sourceIndexNewer: true as const } : {}),
      reason: `${
        status.reason ??
        `Fortemi Core static index for graph '${graph}' is stale or incomplete`
      }. Re-run 'aiwg index sync${graph === "project" ? "" : ` --graph ${graph}`}' or pass '--backend local' to use the legacy local index.`,
    };
  }

  try {
    const exported = consumeFortemiCoreExport(status.exportPath, status.exportChecksum);
    if (exported.schema_version !== "aiwg.fortemi.index.export.v2") {
      return {
        reason: `Fortemi Core static index has schema '${exported.schema_version}', expected 'aiwg.fortemi.index.export.v2'. Re-run 'aiwg index sync'.`,
      };
    }
    return { exported };
  } catch (err) {
    return {
      reason: `Fortemi Core static index could not be read: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

