// Present stable setup questions with readable names while retaining stored IDs.
import type { InterviewQuestion } from './interview.js';
import type { SetupAnswer, SetupPlan } from './plan-types.js';

const labels: Record<string, string> = {
  scope: 'Setup location', workspaces: 'Project folders', root: 'Repository or package',
  'scan-opt-in': 'Additional folders', use: 'How you will use AIWG', team: 'Working with others',
  provider: 'AI tool', scripts: 'Project shortcuts', 'config-dir': 'Configuration location',
  'credential-source': 'Sign-in reference', 'worker-dispatch': 'Additional AI workers',
  'worker-config': 'Worker settings', jev: 'Jev decision service', 'jev-options': 'Jev settings',
  signing: 'Signed commits', delivery: 'How changes are delivered', tracker: 'Issue tracking',
};
export function questionLabel(id: string): string {
  const parts = id.split('.');
  const provider = parts.at(-1);
  return `${labels[parts[1]] ?? 'Setup choice'}${provider && provider !== 'shared' ? ` (${provider})` : ''}`;
}

export function presentInterviewQuestion(question: InterviewQuestion, current: SetupAnswer | undefined,
  questions: InterviewQuestion[]): string[] {
  const number = questions.findIndex(q => q.questionId === question.questionId) + 1;
  const lines = [`Question ${number}: ${questionLabel(question.questionId)}`, question.explanation];
  if (question.workspace) lines.push(`Project: ${question.workspace}`);
  if (question.input === 'credential') lines.push('Use env:NAME, file:/absolute/path, store:NAME, or stdin. Press Enter to skip.');
  else if (question.topic === 'signing') lines.push('yes / no; press Enter to keep current settings.');
  else if (question.input === 'policy' && question.topic !== 'delivery') lines.push('Optional: enter settings, or press Enter to skip.');
  else if (question.topic === 'delivery') {
    const modes: Record<string, string> = { 'feature-branch': 'Feature branch', 'pr-required': 'Pull request', direct: 'Direct commits' };
    lines.push(`Options: ${question.options.map(o => `${modes[String(o.value)]} (${o.value})`).join(', ')}; press Enter to skip.`);
    const policy = question.default as Record<string, unknown> | null;
    if (policy && policy.default_branch) lines.push(`Suggested: ${modes[String(policy.mode)]} to ${policy.default_branch}.`);
  }
  else if (question.input === 'scripts') lines.push('Add shortcuts for deploying AIWG, checking setup, and syncing? yes / no (default: yes)');
  else lines.push(`Options: ${question.options.map(o => o.label).join(', ')}; default: ${JSON.stringify(question.default)}`);
  if (current) lines.push(`Current: ${JSON.stringify(current.value)}`);
  return lines;
}

export function interviewNavigation(raw: string, questions: InterviewQuestion[]): string {
  const match = /^edit (\d+)$/.exec(raw.trim());
  return match && questions[Number(match[1]) - 1] ? `edit ${questions[Number(match[1]) - 1].questionId}` : raw;
}

export function reviewChoices(plan: SetupPlan): { deferred: string[]; skipped: string[]; unanswered: string[] } {
  const remaining = plan.unresolvedChoices.filter(choice => !Object.hasOwn(plan.answers, choice.questionId));
  return {
    deferred: remaining.filter(choice => choice.deferredAt).map(choice => choice.questionId),
    skipped: remaining.filter(choice => choice.skippedAt).map(choice => choice.questionId),
    unanswered: remaining.filter(choice => !choice.skippedAt).map(choice => choice.questionId),
  };
}
