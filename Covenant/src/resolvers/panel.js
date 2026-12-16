import Resolver from '@forge/resolver';
import { recordsForIssue, getCommitment, putCommitment, activeDecisions } from '../adapters/store.js';
import { reevaluate } from '../triggers/evaluate.js';
import { redact } from '../adapters/permissions.js';
import { evaluateOptionCore, submitProposalCore } from '../actions/core.js';
import { approve } from '../execution/approve.js';

const resolver = new Resolver();
const STALE_MS = 60 * 60 * 1000;

resolver.define('getPanel', async ({ context }) => {
  const issueKey = context.extension.issue.key;
  const refs = (await recordsForIssue(issueKey)).filter((r) => r.recordType === 'commitment');
  const commitments = [];
  for (const ref of refs) {
    let c = await getCommitment(ref.recordId);
    if (!c.lastEvaluatedAt || Date.now() - Date.parse(c.lastEvaluatedAt) > STALE_MS) c = await reevaluate(c.id);
    commitments.push(c);
  }
  const decisions = await activeDecisions(context.extension.project.key);
  return { commitments: await redact(commitments), decisions: await redact(decisions) };
});

resolver.define('confirmRecord', async ({ payload, context }) => {
  const c = await getCommitment(payload.id);
  // owner or delegated program manager only (role list kept in app settings)
  if (!(await canConfirm(context.accountId, c))) return { error: 'not_authorized' };
  Object.assign(c, { confirmation: 'confirmed', confirmedBy: context.accountId,
    confirmedAt: new Date().toISOString(), authority: c.ownerId === context.accountId ? 'owner' : 'delegate' });
  await putCommitment(c);
  return reevaluate(c.id);
});

resolver.define('setForecast', async ({ payload, context }) => {
  const c = await getCommitment(payload.id);
  if (c.ownerId !== context.accountId) return { error: 'owner_only' };
  Object.assign(c, { forecastDate: payload.date, forecastSource: 'owner', forecastUpdatedAt: new Date().toISOString() });
  await putCommitment(c);
  return reevaluate(c.id);
});

resolver.define('evaluateOption', ({ payload, context }) => evaluateOptionCore(payload, context.accountId));
resolver.define('approve', ({ payload, context }) => approve(payload.interventionId, context.accountId));

export const handler = resolver.getDefinitions();