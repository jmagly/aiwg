import fs from "node:fs";
import { createHash } from "node:crypto";
import type { AiwgFortemiIndexExport } from "./browser-export.js";

/**
 * Emit the v2 JSON document without stringifying a collection or a whole record.
 * Strings are escaped in bounded slices too: a single large text field must not
 * reintroduce V8's string limit. Preserve pretty-print bytes for stable checksums.
 */
function* jsonTokens(value: unknown, maxChars: number, depth = 0, ancestors = new Set<object>()): Generator<string> {
  if (value && typeof value === "object" && "toJSON" in value && typeof value.toJSON === "function") {
    value = value.toJSON();
  }
  if (typeof value === "string") {
    yield '"';
    const sliceChars = Math.floor(maxChars / 6); // A control character can expand to \uXXXX.
    for (let start = 0; start < value.length;) {
      let end = Math.min(start + sliceChars, value.length);
      // Keep surrogate pairs together, including when UTF-8 encoding each write.
      if (end < value.length && /[\uD800-\uDBFF]/.test(value[end - 1]) && /[\uDC00-\uDFFF]/.test(value[end])) end--;
      yield JSON.stringify(value.slice(start, end)).slice(1, -1);
      start = end;
    }
    yield '"';
  } else if (value && typeof value === "object") {
    if (ancestors.has(value)) throw new TypeError("Converting circular structure to JSON");
    ancestors.add(value);
    const array = Array.isArray(value);
    const entries = Array.isArray(value) ? value.map((item, index) => [String(index), item] as const)
      : Object.entries(value).filter(([, item]) => item !== undefined && typeof item !== "function" && typeof item !== "symbol");
    yield array ? "[" : "{";
    for (let i = 0; i < entries.length; i++) {
      yield (i === 0 ? "\n" : ",\n") + "  ".repeat(depth + 1);
      const [key, item] = entries[i];
      if (!array) {
        yield* jsonTokens(key, maxChars, depth + 1, ancestors);
        yield ": ";
      }
      yield* jsonTokens(item, maxChars, depth + 1, ancestors);
    }
    if (entries.length) yield "\n" + "  ".repeat(depth);
    yield array ? "]" : "}";
    ancestors.delete(value);
  } else {
    yield JSON.stringify(value) ?? "null";
  }
}

/** Write and hash the same bounded chunks; publish only complete exports. */
export function writeExport(file: string, exported: AiwgFortemiIndexExport, maxChars: number): string {
  const hash = createHash("sha256");
  const fd = fs.openSync(file, "w");
  try {
    const flush = (chunk: string): void => {
      const bytes = Buffer.from(chunk, "utf-8");
      hash.update(bytes);
      for (let offset = 0; offset < bytes.length;) offset += fs.writeSync(fd, bytes, offset, bytes.length - offset);
    };
    let pending = "";
    for (const token of jsonTokens(exported, maxChars)) {
      if (pending.length + token.length > maxChars) {
        flush(pending);
        pending = "";
      }
      pending += token;
    }
    flush(pending);
    flush("\n");
    return hash.digest("hex");
  } finally {
    fs.closeSync(fd);
  }
}

