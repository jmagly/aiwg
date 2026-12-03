// Fresh-process fixture driver: only lower inert inputs received over stdin.
import { readFileSync } from 'node:fs';
import { lowerJobExecution } from '../../../../agentic/code/frameworks/cicd-complete/validators/job-execution.mjs';
const { pipeline, environments, bindings } = JSON.parse(readFileSync(0, 'utf8'));
process.stdout.write(lowerJobExecution(pipeline, environments, bindings));
