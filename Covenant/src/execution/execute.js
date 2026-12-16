import { getApprovalByExecutionId, putApproval, getIntervention, putIntervention, getCommitment,
  activeDecisions } from '../adapters/store.js';
import { buildGraph } from '../adapters/jira.js';
import { evaluateOptionCore } from '../actions/core.js';
import { workStateHash, decisionRevs } from './approve.js';
import { runStage } from './stages.js';

const STAGES = ['createTask', 'linkTask', 'comment', 'updateCommitment', 'reevaluate'];

async function expire(iv, reason) {
  await putIntervention({ ...iv, status: 'expired', reason });
  return { error: reason, needsReapproval: true };
}

export async function executeApproved(executionId, accountId) {
  const a = await getApprovalByExecutionId(executionId);
  if (!a) return { error: 'unknown execution id' };
  const iv = await getIntervention(a.interventionId);
  if (iv.status === 'done') return { result: 'already executed', stages: iv.stages };   // replay-safe
  const c = await getCommitment(iv.commitmentId);

  // Pre-flight checks run only on the FIRST attempt. A resumed run has already changed Jira
  // (task, links), so re-hashing the work state would wrongly expire a valid approval.
  if (iv.status === 'approved') {
    if (Date.now() > a.expiresAt) return expire(iv, 'approval expired');
    const graph = await buildGraph(c.deliverableIssueKey, 'app');
    if (workStateHash(graph) !== a.workStateHash) return expire(iv, 'work changed since approval');
    if (decisionRevs(await activeDecisions(c.projectKey)).join() !== a.decisionRevisions.join())
      return expire(iv, 'decisions changed since approval');
    const recheck = await evaluateOptionCore({ commitmentId: c.id, optionJson: JSON.stringify(iv.change) }, accountId);
    if (!recheck.feasible) return expire(iv, 'option no longer feasible');   // execution can't bypass the checker
    iv.status = 'executing';
    await putIntervention(iv);
  } else if (iv.status !== 'executing') {
    return { error: `intervention is ${iv.status}` };
  }

  for (const stage of STAGES) {
    if (iv.stages.find((s) => s.name === stage && s.state === 'done')) continue;  // resume after partial failure
    try {
      const out = await runStage(stage, iv, c, executionId);
      iv.stages = [...iv.stages.filter((s) => s.name !== stage), { name: stage, state: 'done', out }];
    } catch (e) {
      iv.stages = [...iv.stages.filter((s) => s.name !== stage), { name: stage, state: 'failed', error: String(e) }];
      await putIntervention(iv);
      return { error: `stage ${stage} failed; retry resumes here`, stages: iv.stages };
    }
    await putIntervention(iv);
  }
  iv.status = 'done';
  await putIntervention(iv);
  await putApproval({ ...a, used: true });
  return { result: 'done', stages: iv.stages };
}