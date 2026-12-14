// Carry logical source identity through provider helpers that rebuild their options.
import fs from 'node:fs';
import path from 'node:path';
import { deploymentPathNormalizer } from './deployment-path-normalization.mjs';
const contextName = 'skill-deployment-context.json';
const journalName = 'skill-authorizations.jsonl';

export function writeStagedSkillContext(temp, context) {
  fs.writeFileSync(path.join(temp, contextName), JSON.stringify(context));
  fs.writeFileSync(path.join(temp, journalName), '');
}

export function stagedSkillOptions(destDir, opts) {
  if (opts.logicalInputPath) return opts;
  let directory = path.resolve(destDir);
  while (path.dirname(directory) !== directory) {
    const file = path.join(directory, contextName);
    if (fs.existsSync(file)) {
      const context = JSON.parse(fs.readFileSync(file, 'utf8'));
      const normalize = deploymentPathNormalizer(context);
      return { ...opts, deploySource: context.deploySource, deployVersion: context.deployVersion,
        logicalInputPath: normalize, logicalOutputPath: normalize,
        authorizedSkillFiles: { add: file => fs.appendFileSync(path.join(directory, journalName), `${JSON.stringify(file)}\n`) } };
    }
    directory = path.dirname(directory);
  }
  return opts;
}

export function readStagedSkillAuthorizations(temp) {
  return fs.readFileSync(path.join(temp, journalName), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
}
