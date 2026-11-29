#!/usr/bin/env node
// Execute the UX handoff skill's deterministic check through existing routing.
import { importImpl } from '../_resolve-impl.mjs';

const { writeUxHandoffIndex } = await importImpl(import.meta.url, 'artifacts/ux-handoff-index.js');
const [slug, projectDir = process.cwd(), ...extra] = process.argv.slice(2);
try {
  if (!slug || extra.length) throw new Error('Usage: node tools/ux/handoff-index.mjs <slug> [project-dir]');
  const result = writeUxHandoffIndex({ slug, projectDir });
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.complete ? 0 : 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
