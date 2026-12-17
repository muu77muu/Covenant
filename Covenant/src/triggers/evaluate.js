import { buildGraph } from '../adapters/jira.js';
import { getCommitment, putCommitment, interventionsForCommitment } from '../adapters/store.js';
import { evaluateCommitment } from '../engine/risk.js';
import { urgencyScore, escalationsDue } from '../engine/urgency.js';
import { notifyStateChange, sendEscalation } from './notify.js';

// A recovery approved during the current at-risk period means someone is already acting,
// so the "still at risk" escalation is not needed.
async function recoveryApprovedSince(c) {
  const ivs = await interventionsForCommitment(c.id);
  return ivs.some((iv) => ['approved', 'executing', 'done'].includes(iv.status)
    && iv.approvedAt && iv.approvedAt >= c.atRiskSince);
}

export async function reevaluate(commitmentId, today = new Date().toISOString().slice(0, 10)) {
  const c = await getCommitment(commitmentId);
  if (!c) return;
  const graph = await buildGraph(c.deliverableIssueKey, 'app');   // fresh state: event order doesn't matter
  const issue = graph[c.deliverableIssueKey];
  if (!issue) return;                                             // deleted or app lost access
  const r = evaluateCommitment(c, graph, issue, today);
  const changed = r.risk !== c.risk;
  const now = new Date();

  // Track when the current at-risk period began, for the "still at risk after N hours" escalation.
  if (r.risk === 'at_risk' && (c.risk !== 'at_risk' || !c.atRiskSince)) c.atRiskSince = now.toISOString();
  if (r.risk !== 'at_risk') delete c.atRiskSince;

  Object.assign(c, { risk: r.risk, riskReasons: r.reasons, impact: r.impact,
    forecast: r.forecast, lifecycle: r.lifecycle ?? c.lifecycle, lastEvaluatedAt: now.toISOString() });
  c.urgency = urgencyScore(c, today);

  if (changed && r.risk === 'at_risk') await notifyStateChange(c);  // sets c.lastNotified

  // Escalations: each is sent once (keyed in c.escalations); a failed one is retried next run.
  let due = escalationsDue(c, today, now.getTime());
  if (due.some((e) => e.kind === 'still_at_risk') && (await recoveryApprovedSince(c))) {
    due = due.filter((e) => e.kind !== 'still_at_risk');
  }
  for (const e of due) {
    if (await sendEscalation(c, e)) c.escalations = { ...(c.escalations ?? {}), [e.key]: now.toISOString() };
  }

  await putCommitment(c);                                          // persist after notifying
  return c;
}
