import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const addon = 'agentic/code/addons/writing-quality';
const read = (file: string) => readFileSync(`${addon}/${file}`, 'utf8');

describe('evidence-backed editing guidance (#4874)', () => {
  it('dates every retained structural pattern and provides its evidence or house-style basis', () => {
    const common = read('patterns/common-ai-tells.md');
    expect(common).toContain('Reviewed 2026-12-08');
    expect(common).toContain('2027-03-08');
    for (const section of common.split(/\n### /).slice(1)) {
      expect(section).toMatch(/\*\*Evidence:\*\* .*REF-\d+|\*\*Evidence:\*\* house style/);
    }
    const checklist = read('validation/banned-patterns.md');
    for (const row of checklist.split('\n').filter(line => /^\| [A-Z]/.test(line) && !line.startsWith('| Pattern '))) {
      expect(row).toMatch(/REF-\d+|house style/);
    }
  });

  it('replaces static phrase replacement tables with a quarterly genre-baseline audit', () => {
    for (const file of ['patterns/common-ai-tells.md', 'validation/banned-patterns.md', 'skills/ai-pattern-detection/SKILL.md', 'skills/ai-pattern-detection/references/quick-patterns.md']) {
      const text = read(file);
      expect(text).toMatch(/genre baseline/i);
      expect(text).toMatch(/quarterly/i);
      expect(text).toContain('REF-6112');
      expect(text).not.toMatch(/inside jokes|typos \(occasionally\)|Legacy High-Priority Patterns|Instead of \| Use/);
    }
  });
});
