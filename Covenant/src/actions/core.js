import { getCommitment, activeDecisions, putIntervention } from '../adapters/store.js';
import { buildGraph } from '../adapters/jira.js';
import { evaluateAction } from '../engine/rules.js';
import { simulate } from '../engine/simulate.js';
import { pickForecast } from '../engine/risk.js';

const TYPES = ['RESCHEDULE', 'DECOUPLE', 'REQUEST_APPROVAL', 'REDUCE_SCOPE', 'CUSTOMER_RELEASE'];
export function parseOption(json) {
  const o = JSON.parse(json);
  if (!TYPES.includes(o.type)) throw new Error(`unsupported option type ${o.type}`);
  return o;
}

export async function evaluateOptionCore({ commitmentId, optionJson }, accountId) {
  const c = await getCommitment(commitmentId);
  const option = parseOption(optionJson);
  const today = new Date().toISOString().slice(0, 10);
  const graph = await buildGraph(c.deliverableIssueKey, 'app');
  const decisions = await activeDecisions(c.projectKey);
  const compliance = evaluateAction({ actionType: option.actionType ?? option.type, ...option }, decisions);
  const f = pickForecast(c, graph[c.deliverableIssueKey], today);
  const impact = ['RESCHEDULE', 'DECOUPLE'].includes(option.type) && f
    ? simulate(option, c, graph, f.date, today)
    : { simulated: false };
  const feasible = compliance.result !== 'CONFLICT' && compliance.result !== 'UNKNOWN'
    && (impact.simulated === false || impact.improved);
  return { option, compliance, impact, feasible,
    requiresRenegotiation: option.type === 'RESCHEDULE' && option.issueKey === c.deliverableIssueKey };
}

export async function submitProposalCore(args, accountId) {
  const evaluation = await evaluateOptionCore(args, accountId);   // re-evaluate; never trust a prior result
  if (!evaluation.feasible) return { error: 'not_feasible', evaluation };
  const id = `int-${Date.now()}`;
  await putIntervention({ id, commitmentId: args.commitmentId, status: 'proposed', change: evaluation.option,
    evaluation, proposedBy: accountId, stages: [] });
  return { interventionId: id, message: 'Proposal saved. Approve it in the Kept panel on the deliverable issue.' };
}