// Parses the read-only adoption-plan command without invoking any writer or interactive consumer.
import { resolve } from 'node:path';
import { AiwgError, EXIT_CODES } from '../cli/errors.js';
import { authorizationAdoptionPlan, adoptionPlanSummary, type AdoptionPlanOptions } from '../policy/authorization-adoption-plan.js';
export async function authorizationAdoptionCli(args: string[], cwd: string): Promise<void> {
  const values: Record<string, string> = {};
  const evidenceFiles: string[] = [], resources: string[] = [];
  let json = false;
  try {
    for (let i = 0; i < args.length; i++) {
      const flag = args[i];
      if (flag === '--json' && !json) { json = true; continue; }
      if (!['--target', '--evidence-file', '--environment', '--expires-at', '--actor', '--resource'].includes(flag)
        || !args[i + 1] || args[i + 1].startsWith('--')) throw new Error('Invalid adoption-plan option');
      const value = args[++i];
      if (flag === '--evidence-file') evidenceFiles.push(resolve(cwd, value));
      else if (flag === '--resource') resources.push(value);
      else if (values[flag]) throw new Error('Duplicate adoption-plan option');
      else values[flag] = value;
    }
    const options: AdoptionPlanOptions = { evidenceFiles, resources,
      environment: values['--environment'], expiresAt: values['--expires-at'], actor: values['--actor'] };
    const plan = await authorizationAdoptionPlan(resolve(cwd, values['--target'] ?? '.'), options);
    console.log(json ? JSON.stringify(plan, null, 2) : adoptionPlanSummary(plan));
  } catch (error) {
    throw new AiwgError({ code: 'ERR_AUTHORIZATION_ADOPTION_PLAN',
      message: error instanceof Error && /^(Authorization adoption|Invalid adoption|Duplicate adoption)/.test(error.message)
        ? error.message : 'Authorization adoption plan failed closed; invalid or unreadable policy input', exitCode: EXIT_CODES.USAGE });
  }
}
