// Persist navigation choices separately from consent and show readable setup text.
import { afterEach, beforeEach, expect, it } from 'vitest';
import { conductInterview } from '../../../src/cli/handlers/guided-setup.js';
import { buildInterviewPlan, interviewQuestions, questionId } from '../../../src/discovery/interview.js';
import { interviewNavigation, presentInterviewQuestion, reviewChoices } from '../../../src/discovery/question-presentation.js';
import { readSetupPlan, writeSetupPlan } from '../../../src/discovery/plan-store.js';
import { renderHumanReview, reviewGuidedPlan } from '../../../src/discovery/plan-apply.js';
import { guidedInventory, INTERVIEW_TIME } from '../../helpers/guided-setup-fixture.js';
import { guidedHarness } from '../../helpers/guided-setup-harness.js';

let harness: ReturnType<typeof guidedHarness>;
beforeEach(() => { harness = guidedHarness('aiwg-question-text-'); });
afterEach(() => harness.cleanup());

it('shows readable names, project paths and edit numbers without stage names or IDs', () => {
  const root = harness.project;
  const answers = {
    [questionId('tools', 'provider', root, 'claude')]: { value: true, source: 'interview' as const, answeredAt: INTERVIEW_TIME },
    [questionId('capabilities', 'jev', root)]: { value: 'enable', source: 'interview' as const, answeredAt: INTERVIEW_TIME },
  };
  const questions = interviewQuestions({ inventory: guidedInventory(root), workspaceRoot: root }, answers);
  for (const question of questions) {
    const text = presentInterviewQuestion(question, undefined, questions).join('\n');
    expect(text).toMatch(/^Question \d+: /);
    expect(text).not.toMatch(/\bA[1-4]\b|\bquotaScope\b|force_push_policy/);
    expect(text).not.toContain(question.questionId);
  }
  expect(interviewNavigation('edit 2', questions)).toBe(`edit ${questions[1].questionId}`);
});

it('persists skipped choices, lists them separately, and does not enable integrations', async () => {
  const root = harness.project;
  const context = { inventory: guidedInventory(root), workspaceRoot: root };
  const session = await conductInterview({ context, answers: {}, interactive: true,
    ask: async q => q.optional ? 'skip' : '', now: () => INTERVIEW_TIME,
    save: plan => writeSetupPlan(root, plan) });
  const plan = await readSetupPlan(root, session.plan.id);
  const jev = questionId('capabilities', 'jev', root);
  expect(plan.unresolvedChoices.find(q => q.questionId === jev)?.skippedAt).toBe(INTERVIEW_TIME);
  expect(Object.hasOwn(plan.answers, jev)).toBe(false);
  expect(plan.actions.some(a => a.kind === 'configure-jev' || a.kind === 'configure-worker-dispatch')).toBe(false);
  const review = await reviewGuidedPlan(plan, plan.inventory, {
    exists: async () => false, installMode: async () => ({ devMode: false, method: 'fixture', root }),
  });
  expect(review.skipped).toContain(jev);
  expect(review.unanswered).not.toContain(jev);
  expect(renderHumanReview(review)).toContain('skipped questions:');
  expect(renderHumanReview(review)).not.toContain(`unanswered questions: ${jev}`);
  const rebuilt = buildInterviewPlan(context, plan.answers, INTERVIEW_TIME, plan);
  expect(reviewChoices(rebuilt).skipped).toEqual(review.skipped);
});

it('replaces a skip with defer or an answer when the user revisits the question', async () => {
  const root = harness.project;
  const context = { inventory: guidedInventory(root), workspaceRoot: root };
  const run = (previous?: ReturnType<typeof buildInterviewPlan>, navigation = 'skip') => conductInterview({
    context, previous, answers: previous?.answers ?? {}, interactive: true, now: () => INTERVIEW_TIME,
    ask: async q => q.topic === 'jev' ? navigation : q.optional ? 'skip' : '', save: async () => {},
  });
  const skipped = (await run()).plan;
  const deferred = (await run(skipped, 'defer')).plan;
  const jev = questionId('capabilities', 'jev', root);
  expect(reviewChoices(deferred).deferred).toContain(jev);
  expect(reviewChoices(deferred).skipped).not.toContain(jev);
  const answered = (await run(deferred, 'decline')).plan;
  expect(answered.answers[jev].value).toBe('decline');
  expect(answered.unresolvedChoices.find(q => q.questionId === jev)?.deferredAt).toBeUndefined();
  expect(answered.unresolvedChoices.find(q => q.questionId === jev)?.skippedAt).toBeUndefined();
});
