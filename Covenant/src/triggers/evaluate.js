import { buildGraph } from '../adapters/jira.js';
import { getCommitment, putCommitment } from '../adapters/store.js';
import { evaluateCommitment } from '../engine/risk.js';
import { notifyStateChange } from './notify.js';

export async function reevaluate(commitmentId, today = new Date().toISOString().slice(0, 10)) {
  const c = await getCommitment(commitmentId);
  if (!c) return;
  const graph = await buildGraph(c.deliverableIssueKey, 'app');   // fresh state: event order doesn't matter
  const issue = graph[c.deliverableIssueKey];
  if (!issue) return;                                             // deleted or app lost access
  const r = evaluateCommitment(c, graph, issue, today);
  const changed = r.risk !== c.risk;
  Object.assign(c, { risk: r.risk, riskReasons: r.reasons, impact: r.impact,
    forecast: r.forecast, lifecycle: r.lifecycle ?? c.lifecycle, lastEvaluatedAt: new Date().toISOString() });
  if (changed && r.risk === 'at_risk') await notifyStateChange(c);  // sets c.lastNotified
  await putCommitment(c);                                          // persist after notifying
  return c;
}