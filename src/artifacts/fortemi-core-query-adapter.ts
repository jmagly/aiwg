import type { PrebuiltSelection } from './relations.js';
import { loadFortemiCoreExport } from './fortemi-core-export-reader.js';
export { loadFortemiCoreExport } from './fortemi-core-export-reader.js';
import { tokenize, recordToStaticResult, recordBody, matchesPath, artifactTypeFromRecord, scoreStaticRecord } from './fortemi-core-static-ranking.js';
export { scoreStaticRecord } from './fortemi-core-static-ranking.js';
import { extractRuleBindings } from './index-builder.js';
import type {
  ArtifactIndex,
  DependencyGraph,
  GraphType,
  MetadataEntry,
} from "./types.js";
import type {
  AiwgFortemiIndexExport,
  AiwgFortemiRecord,
} from "./browser-export.js";
import { bm25Rank, type FullTextDoc } from "./fulltext.js";
import {
  operationalStateQueryProjection,
  type OperationalStateQueryProjection,
} from "./operational-state.js";

export interface FortemiCoreLoadResult {
  entries: MetadataEntry[];
  reason?: string;
  sourceIndexNewer?: true;
}

export interface FortemiCoreExportLoadResult {
  exported?: AiwgFortemiIndexExport;
  reason?: string;
  sourceIndexNewer?: true;
}

export interface FortemiCoreDependencyGraphLoadResult {
  graph?: DependencyGraph;
  reason?: string;
}

export interface FortemiCoreStaticSearchOptions {
  graph?: GraphType;
  text: string;
  limit?: number;
}

export interface FortemiCoreStaticHybridSearchOptions extends FortemiCoreStaticSearchOptions {
  path?: string;
  type?: string;
  phase?: string;
  tags?: string[];
}

export interface FortemiCoreStaticSearchResult {
  path: string;
  type: string;
  title: string;
  summary?: string;
  score: number;
  matched: string[];
  operational_state?: OperationalStateQueryProjection;
}

export interface FortemiCoreStaticFulltextResult extends FortemiCoreStaticSearchResult {
  phase: string;
  tags: string[];
  summary: string;
}

export interface FortemiCoreAiwgDiscoveryOptions {
  graph?: GraphType;
  text: string;
  limit?: number;
  types?: string[];
  sourcePaths?: FortemiCoreVerifiedSourcePaths;
}

/** Explicit paths produced by the signed web-release resolver. */
export interface FortemiCoreVerifiedSourcePaths {
  manifestPath: string;
  exportPath: string;
  manifestSha256: string;
  manifestSize: number;
  exportSha256: string;
  exportSize: number;
}

export interface FortemiCoreAiwgDiscoveryResult {
  entry: MetadataEntry;
  score: number;
}

function entryFromRecord(record: AiwgFortemiRecord): MetadataEntry {
  const indexedFrontmatter = record.search?.frontmatter ?? {};
  const indexedSearchTerms = indexedFrontmatter.aiwg_search_terms;
  const indexedScript = indexedFrontmatter.aiwg_script;
  return {
    path: record.source.path,
    ...(indexedFrontmatter.aiwg_memory_record && typeof indexedFrontmatter.aiwg_memory_record === 'object'
      ? { memoryRecord: indexedFrontmatter.aiwg_memory_record as MetadataEntry['memoryRecord'] } : {}),
    type: artifactTypeFromRecord(record),
    kind:
      typeof indexedFrontmatter.aiwg_kind === "string"
        ? indexedFrontmatter.aiwg_kind
        : undefined,
    sourceType:
      typeof indexedFrontmatter.aiwg_source_type === "string"
        ? indexedFrontmatter.aiwg_source_type
        : undefined,
    phase: record.search?.phase ?? record.facets.phase?.[0] ?? "",
    title: record.title,
    name: record.name ?? record.search?.name,
    tags: record.tags,
    created: record.source.updated_at ?? record.updated_at,
    updated: record.updated_at,
    checksum: record.source.checksum ?? "",
    summary: record.summary ?? record.search?.summary ?? record.text,
    dependencies: record.relationships
      .filter((relationship) => relationship.direction === "upstream")
      .map(
        (relationship) =>
          relationship.target_path ??
          relationship.source_path ??
          relationship.target_id,
      ),
    dependents: record.relationships
      .filter((relationship) => relationship.direction === "downstream")
      .map(
        (relationship) =>
          relationship.target_path ??
          relationship.source_path ??
          relationship.target_id,
      ),
    triggers: record.search?.triggers,
    ...(artifactTypeFromRecord(record) === 'template' && typeof indexedFrontmatter.outputKind === 'string'
      ? { outputKind: indexedFrontmatter.outputKind } : {}),
    capability: record.search?.capability,
    searchTerms: Array.isArray(indexedSearchTerms)
      ? indexedSearchTerms.filter((term): term is string => typeof term === "string")
      : undefined,
    kernel:
      typeof record.search?.frontmatter?.kernel === "boolean"
        ? record.search.frontmatter.kernel
        : undefined,
    script:
      indexedScript && typeof indexedScript === "object"
        && typeof (indexedScript as Record<string, unknown>).entrypoint === "string"
        && typeof (indexedScript as Record<string, unknown>).runtime === "string"
        ? indexedScript as MetadataEntry["script"]
        : undefined,
    ...extractRuleBindings(indexedFrontmatter),
    ...(Array.isArray(indexedFrontmatter.aiwg_governed_paths) ? { governedPaths: indexedFrontmatter.aiwg_governed_paths.filter((value): value is string => typeof value === "string") } : {}),
    operationalState: record.operational_state,
  };
}

export function loadFortemiCoreMetadataEntries(
  cwd: string,
  graph: GraphType = "project",
  sourcePaths?: FortemiCoreVerifiedSourcePaths,
  prebuiltSelection?: PrebuiltSelection,
): FortemiCoreLoadResult {
  const loaded = loadFortemiCoreExport(cwd, graph, sourcePaths, prebuiltSelection);
  if (!loaded.exported) return {
    entries: [],
    reason: loaded.reason,
    ...(loaded.sourceIndexNewer ? { sourceIndexNewer: true as const } : {}),
  };
  return { entries: loaded.exported.items.map(entryFromRecord) };
}

export async function queryFortemiCoreAiwgDiscovery(
  cwd: string,
  options: FortemiCoreAiwgDiscoveryOptions,
):
  Promise<
    | { results: FortemiCoreAiwgDiscoveryResult[]; reason?: undefined }
    | { results: []; reason: string }
  > {
  const loaded = loadFortemiCoreExport(
    cwd,
    options.graph ?? "framework",
    options.sourcePaths,
  );
  if (!loaded.exported) {
    return {
      results: [],
      reason: loaded.reason ?? "Fortemi Core static index is unavailable.",
    };
  }

  const typeSet = options.types && options.types.length > 0
    ? new Set(options.types)
    : null;
  const dedicatedRecordTypes = new Set([
    "skill", "agent", "command", "rule", "behavior", "flow", "workflow",
  ]);
  const fortemiTypes = options.types
    ? [...new Set(options.types.map((type) =>
        dedicatedRecordTypes.has(type) ? `aiwg.${type === "workflow" ? "flow" : type}` : "aiwg.artifact",
      ))]
    : undefined;
  const requestedLimit = options.limit ?? 10;
  const includesGenericRecordType = fortemiTypes?.includes("aiwg.artifact") ?? false;
  const { queryAiwgFortemiIndex } = await import("@fortemi/core/aiwg-index");
  const queried = queryAiwgFortemiIndex(loaded.exported as any, options.text, {
    // `template`, `runbook`, and `hook` are intentionally represented by the
    // server-owned generic aiwg.artifact record type. Overfetch before the
    // exact artifact-type post-filter so unrelated generic artifacts cannot
    // crowd the requested operational type out of the candidate window.
    limit: includesGenericRecordType ? loaded.exported.items.length : requestedLimit,
    rank: true,
    includeMatches: false,
    searchProfile: "aiwg-discovery",
    ...(fortemiTypes && fortemiTypes.length > 0 ? { types: fortemiTypes as any } : {}),
  });
  const rankedItems =
    queried.rankedItems ??
    queried.items.map((item, index) => ({
      item,
      rank: queried.items.length - index,
    }));

  const maxRank = Math.max(
    1,
    ...rankedItems.map((result) =>
      typeof result.rank === "number" ? result.rank : 0,
    ),
  );
  const results = rankedItems
    .map((result, index) => {
      const entry = entryFromRecord(result.item as AiwgFortemiRecord);
      return {
        entry,
        score: typeof result.rank === "number"
          ? result.rank / maxRank
          : (rankedItems.length - index) / rankedItems.length,
      };
    })
    .filter((result) => !typeSet || typeSet.has(result.entry.type))
    .slice(0, requestedLimit);

  return { results };
}

export function buildFortemiCoreArtifactIndex(
  cwd: string,
  graph: GraphType = "project",
): ArtifactIndex | null {
  const loaded = loadFortemiCoreExport(cwd, graph);
  if (!loaded.exported) return null;
  const entries = loaded.exported.items.map(entryFromRecord);
  return {
    version: "fortemi-core-v2",
    builtAt: new Date(0).toISOString(),
    buildTimeMs: 0,
    entries: Object.fromEntries(
      entries.map((entry) => [entry.path, entry]),
    ),
  };
}

export function buildFortemiCoreDependencyGraph(
  cwd: string,
  graph: GraphType = "project",
): FortemiCoreDependencyGraphLoadResult {
  const loaded = loadFortemiCoreExport(cwd, graph);
  if (!loaded.exported) return { reason: loaded.reason };

  const dependencyGraph: DependencyGraph = {};
  for (const record of loaded.exported.items) {
    const sourcePath = record.source.path;
    dependencyGraph[sourcePath] ??= { upstream: [], downstream: [] };

    for (const relationship of record.relationships) {
      const targetPath =
        relationship.target_path ??
        relationship.source_path ??
        relationship.target_id;
      if (!targetPath || relationship.direction === "related") continue;
      const direction = relationship.direction ?? "upstream";
      dependencyGraph[sourcePath][direction].push({
        path: targetPath,
        type: relationship.type,
      });
    }
  }

  return { graph: dependencyGraph };
}

export function queryFortemiCoreStaticSemanticIndex(
  cwd: string,
  options: FortemiCoreStaticSearchOptions,
):
  | { results: FortemiCoreStaticSearchResult[]; reason?: undefined }
  | { results: []; reason: string } {
  const loaded = loadFortemiCoreExport(cwd, options.graph ?? "project");
  if (!loaded.exported)
    return {
      results: [],
      reason: loaded.reason ?? "Fortemi Core static index is unavailable.",
    };

  const terms = tokenize(options.text);
  if (terms.length === 0) return { results: [] };

  const results = loaded.exported.items
    .map((record) => {
      const scored = scoreStaticRecord(record, terms);
      return { record, ...scored };
    })
    .filter((result) => result.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.record.source.path.localeCompare(b.record.source.path),
    )
    .slice(0, options.limit ?? 10)
    .map((result) =>
      recordToStaticResult(result.record, result.score, result.matched),
    );

  return { results };
}

export function queryFortemiCoreStaticFulltextIndex(
  cwd: string,
  options: FortemiCoreStaticHybridSearchOptions,
):
  | { results: FortemiCoreStaticFulltextResult[]; reason?: undefined }
  | { results: []; reason: string } {
  const loaded = loadFortemiCoreExport(cwd, options.graph ?? "project");
  if (!loaded.exported)
    return {
      results: [],
      reason: loaded.reason ?? "Fortemi Core static index is unavailable.",
    };

  const recordsByPath = new Map<string, AiwgFortemiRecord>();
  const docs: FullTextDoc[] = [];
  const tags = new Set((options.tags ?? []).map((tag) => tag.toLowerCase()));
  for (const record of loaded.exported.items) {
    if (options.path && !matchesPath(record.source.path, options.path))
      continue;
    if (options.type && artifactTypeFromRecord(record) !== options.type)
      continue;
    if (options.phase && record.search?.phase !== options.phase) continue;
    if (tags.size > 0) {
      const recordTags = new Set(record.tags.map((tag) => tag.toLowerCase()));
      let hasAllTags = true;
      for (const tag of tags) {
        if (!recordTags.has(tag)) {
          hasAllTags = false;
          break;
        }
      }
      if (!hasAllTags) continue;
    }
    const body = recordBody(record);
    if (!body.trim()) continue;
    recordsByPath.set(record.source.path, record);
    docs.push({ id: record.source.path, text: body });
  }

  const hits = bm25Rank(docs, options.text);
  return {
    results: hits.slice(0, options.limit ?? 20).map((hit) => {
      const record = recordsByPath.get(hit.id)!;
      return {
        path: record.source.path,
        type: artifactTypeFromRecord(record),
        phase: record.search?.phase ?? record.facets.phase?.[0] ?? "",
        tags: record.tags,
        title: record.title,
        summary: record.summary ?? record.search?.summary ?? record.text,
        score: Math.round(hit.score * 1000) / 1000,
        matched: hit.matchedTerms,
        ...(record.operational_state
          ? { operational_state: operationalStateQueryProjection(record.operational_state) }
          : {}),
      };
    }),
  };
}

export function queryFortemiCoreStaticHybridIndex(
  cwd: string,
  options: FortemiCoreStaticHybridSearchOptions,
):
  | { results: FortemiCoreStaticSearchResult[]; reason?: undefined }
  | { results: []; reason: string } {
  const loaded = loadFortemiCoreExport(cwd, options.graph ?? "project");
  if (!loaded.exported)
    return {
      results: [],
      reason: loaded.reason ?? "Fortemi Core static index is unavailable.",
    };

  const terms = tokenize(options.text);
  const tags = new Set((options.tags ?? []).map((tag) => tag.toLowerCase()));

  const results = loaded.exported.items
    .filter((record) => {
      if (options.path && !matchesPath(record.source.path, options.path))
        return false;
      if (options.type && artifactTypeFromRecord(record) !== options.type)
        return false;
      if (options.phase && record.search?.phase !== options.phase) return false;
      if (tags.size > 0) {
        const recordTags = new Set(record.tags.map((tag) => tag.toLowerCase()));
        for (const tag of tags) {
          if (!recordTags.has(tag)) return false;
        }
      }
      return true;
    })
    .map((record) => {
      const scored = scoreStaticRecord(record, terms);
      let score = scored.score;
      const matched = [...scored.matched];
      if (options.path) {
        score += 1;
        matched.push("path");
      }
      if (options.type) {
        score += 0.5;
        matched.push("type");
      }
      if (options.phase) {
        score += 0.5;
        matched.push("phase");
      }
      if (tags.size > 0) {
        score += tags.size * 0.5;
        matched.push("tags");
      }
      return { record, score, matched };
    })
    .filter((result) => result.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.record.source.path.localeCompare(b.record.source.path),
    )
    .slice(0, options.limit ?? 10)
    .map((result) =>
      recordToStaticResult(result.record, result.score, result.matched),
    );

  return { results };
}
