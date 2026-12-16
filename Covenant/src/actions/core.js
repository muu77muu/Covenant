import { randomUUID } from 'node:crypto';
import { getCommitment, activeDecisions, putIntervention } from '../adapters/store.js';
import { buildGraph } from '../adapters/jira.js';
import { evaluateAction } from '../engine/rules.js';
import { simulate } from '../engine/simulate.js';
import { pickForecast } from '../engine/risk.js';

const TYPES = ['RESCHEDULE', 'DECOUPLE', 'REQUEST_APPROVAL', 'REDUCE_SCOPE', 'CUSTOMER_RELEASE'];
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

// Parses and validates the option JSON the agent (or panel) sends. Throws a readable error on bad input.
export function parseOption(json) {
  const o = typeof json === 'string' ? JSON.parse(json) : json;
  if (!o || typeof o !== 'object') throw new Error('option must be a JSON object');
  if (!TYPES.includes(o.type)) throw new Error(`unsupported option type ${o.type}`);
  if (o.type === 'RESCHEDULE' && (!o.issueKey || !ISO_DATE.test(o.newDate ?? ''))) {
    throw new Error('RESCHEDULE needs issueKey and newDate (YYYY-MM-DD)');
  }
  if (o.type === 'DECOUPLE' && (!o.fromKey || !o.toKey)) throw new Error('DECOUPLE needs fromKey and toKey');
  return o;
}

export async function evaluateOptionCore({ commitmentId, optionJson }, accountId) {
  const c = await getCommitment(commitmentId);
  if (!c) throw new Error(`unknown commitment ${commitmentId}`);
  const option = parseOption(optionJson);
  const today = new Date().toISOString().slice(0, 10);
  const graph = await buildGraph(c.deliverableIssueKey, 'app');
  const deliverable = graph[c.deliverableIssueKey];
  if (!deliverable) throw new Error(`deliverable ${c.deliverableIssueKey} is not accessible`);

  // Simulation edits the graph, so every issue the option names must be part of it.
  for (const k of [option.fromKey, option.toKey, option.type === 'RESCHEDULE' && option.issueKey].filter(Boolean)) {
    if (!graph[k]) throw new Error(`${k} is not in the dependency graph of ${c.deliverableIssueKey}`);
  }

  const decisions = await activeDecisions(c.projectKey);
  // actionType defaults to the option type; set it last so an explicit `actionType: undefined` can't erase it
  const compliance = evaluateAction({ ...option, actionType: option.actionType ?? option.type }, decisions);
  const f = pickForecast(c, deliverable, today);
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
  const id = `int-${randomUUID()}`;
  await putIntervention({ id, commitmentId: args.commitmentId, status: 'proposed', change: evaluation.option,
    evaluation, proposedBy: accountId, proposedAt: new Date().toISOString(), stages: [] });
  return { interventionId: id, message: 'Proposal saved. Approve it in the Covenant panel on the deliverable issue.' };
}
