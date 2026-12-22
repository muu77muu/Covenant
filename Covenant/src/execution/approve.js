import { createHash, randomUUID } from 'node:crypto';
import { getIntervention, putIntervention, getCommitment, activeDecisions, putApproval } from '../adapters/store.js';
import { buildGraph } from '../adapters/jira.js';
import { userCanEdit } from '../adapters/permissions.js';

const hash = (x) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
export const workStateHash = (graph) => hash(Object.values(graph)
  .map((i) => [i.key, i.dueDate, i.resolvedOn, i.blocks.slice().sort()]).sort());
export const decisionRevs = (ds) => ds.map((d) => `${d.id}@${d.revision}`).sort();

export async function approve(interventionId, accountId) {
  if (!accountId) return { error: 'no user context' };
  const iv = await getIntervention(interventionId);
  if (!iv) return { error: 'unknown intervention' };
  if (iv.status !== 'proposed') return { error: `intervention is ${iv.status}` };
  const c = await getCommitment(iv.commitmentId);
  if (!c || c.archived) return { error: 'commitment no longer exists' };
  const targets = [c.deliverableIssueKey, ...(iv.change.affectedIssueKeys ?? [])];
  for (const k of targets) if (!(await userCanEdit(k))) return { error: `no edit permission on ${k}` };

  const graph = await buildGraph(c.deliverableIssueKey, 'app');
  const approval = {
    executionId: randomUUID(), interventionId, approverAccountId: accountId,
    changeHash: hash(iv.change), decisionRevisions: decisionRevs(await activeDecisions(c.projectKey)),
    workStateHash: workStateHash(graph), expiresAt: Date.now() + 24 * 3600 * 1000, used: false,
  };
  await putApproval(approval);
  await putIntervention({ ...iv, status: 'approved', executionId: approval.executionId,
    approvedBy: accountId, approvedAt: new Date().toISOString() });
  return { executionId: approval.executionId };
}