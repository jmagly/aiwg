import type { AiwgFortemiRecord } from './browser-export.js';
import type { FortemiCoreStaticSearchResult } from './fortemi-core-query-adapter.js';
import { operationalStateQueryProjection } from './operational-state.js';

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9-]+/)
    .map((term) => term.trim())
    .filter((term) => term.length > 2);
}

function includesAny(text: string, terms: string[]): number {
  const lower = text.toLowerCase();
  let matches = 0;
  for (const term of terms) {
    if (lower.includes(term)) matches++;
  }
  return matches;
}

export function scoreStaticRecord(
  record: AiwgFortemiRecord,
  terms: string[],
): { score: number; matched: string[] } {
  const fields = [
    { name: "title", text: record.title, weight: 3 },
    { name: "name", text: record.name ?? record.search?.name ?? "", weight: 3 },
    {
      name: "summary",
      text: record.summary ?? record.search?.summary ?? "",
      weight: 2,
    },
    { name: "capability", text: record.search?.capability ?? "", weight: 2 },
    {
      name: "triggers",
      text: (record.search?.triggers ?? []).join(" "),
      weight: 2,
    },
    { name: "tags", text: record.tags.join(" "), weight: 2 },
    { name: "body", text: record.search?.body ?? record.text, weight: 1 },
    {
      name: "chunks",
      text: (record.chunks ?? []).map((chunk) => chunk.text).join(" "),
      weight: 1,
    },
  ];

  let score = 0;
  const matched: string[] = [];
  for (const field of fields) {
    const matches = includesAny(field.text, terms);
    if (matches > 0) {
      score += (matches / terms.length) * field.weight;
      matched.push(field.name);
    }
  }
  return { score, matched };
}

export function recordToStaticResult(
  record: AiwgFortemiRecord,
  score: number,
  matched: string[],
): FortemiCoreStaticSearchResult {
  return {
    path: record.source.path,
    type: artifactTypeFromRecord(record),
    title: record.title,
    summary: record.summary ?? record.search?.summary,
    score: Math.round(score * 1000) / 1000,
    matched,
    ...(record.operational_state
      ? { operational_state: operationalStateQueryProjection(record.operational_state) }
      : {}),
  };
}

export function recordBody(record: AiwgFortemiRecord): string {
  const chunks = (record.chunks ?? []).map((chunk) => chunk.text).join("\n");
  return [
    record.search?.body,
    record.text,
    chunks,
    record.summary,
    record.search?.summary,
  ]
    .filter((part): part is string => Boolean(part))
    .join("\n");
}

export function matchesPath(recordPath: string, pattern: string): boolean {
  if (pattern.includes("*")) {
    const doubleStarPlaceholder = "__AIWG_DOUBLE_STAR__";
    const regex = new RegExp(
      `^${pattern
        .replace(/[.+^${}()|[\]\\]/g, "\\$&")
        .replace(/\*\*/g, doubleStarPlaceholder)
        .replace(/\*/g, "[^/]*")
        .replace(new RegExp(doubleStarPlaceholder, "g"), ".*")}$`,
    );
    return regex.test(recordPath);
  }
  return recordPath.includes(pattern);
}

export function artifactTypeFromRecord(record: AiwgFortemiRecord): string {
  if (record.search?.type) return record.search.type;
  if (record.type.startsWith("aiwg.")) return record.type.slice("aiwg.".length);
  return record.type;
}

