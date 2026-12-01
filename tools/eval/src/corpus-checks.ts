// Score actual snapshot metrics, markdown values and deltas against independently authored expectations.
import { isDeepStrictEqual } from 'node:util';
import type { TestCase } from './models/types.js';

function subset(actual: any, expected: any, prefix: string, reasons: string[]): void {
  if (expected && typeof expected === 'object' && !Array.isArray(expected)) {
    for (const [key, value] of Object.entries(expected)) subset(actual?.[key], value, `${prefix}.${key}`, reasons);
  } else if (!isDeepStrictEqual(actual, expected)) reasons.push(`Outcome mismatch: ${prefix}`);
}

export function checkCorpusOutcome(task: TestCase, metrics: unknown, report: string, verified: boolean) {
  const reasons: string[] = [];
  subset(metrics, task.expected.metrics, 'metrics', reasons);
  for (const section of task.expected.sections as string[]) {
    if (!report.includes(`## ${section}\n`)) reasons.push(`Missing report section: ${section}`);
  }
  for (const row of task.expected.rows as string[]) if (!report.includes(row)) reasons.push(`Missing report value: ${row}`);
  if (/\[COMPUTE|\{\{/.test(report)) reasons.push('Unfilled computed output');
  if (!verified) reasons.push('Terminal verifier did not pass');
  return { passed: reasons.length === 0, reasons };
}
