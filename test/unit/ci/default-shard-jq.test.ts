import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import yaml from 'js-yaml';

type Step = { name?: string; run?: string };
const workflows = ['.gitea/workflows/ci.yml', '.gitea/workflows/build-plugins.yml'];
const runsDefaultSuite = (step: Step) => /\bnpm test -- --shard=/.test(step.run ?? '');
const installsJq = (step: Step) => /apt-get install [^\n]*\bjq\b/.test(step.run ?? '');

describe('default test shards provide jq', () => {
  it.each(workflows)('%s installs jq before every job that runs the default suite', path => {
    const workflow = yaml.load(readFileSync(path, 'utf8')) as { jobs: Record<string, { steps?: Step[] }> };
    const jobs = Object.values(workflow.jobs).filter(job => job.steps?.some(runsDefaultSuite));
    expect(jobs.length).toBeGreaterThan(0);
    for (const job of jobs) {
      const install = job.steps!.findIndex(installsJq);
      expect(install).toBeGreaterThanOrEqual(0);
      expect(install).toBeLessThan(job.steps!.findIndex(runsDefaultSuite));
    }
  });
});
