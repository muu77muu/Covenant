import { buildGraph } from '../adapters/jira.js';
import { getCommitment, putCommitment, interventionsForCommitment, recordsForIssue } from '../adapters/store.js';
import { evaluateCommitment } from '../engine/risk.js';
import { urgencyScore, escalationsDue } from '../engine/urgency.js';
import { teamsOf, statusOf } from '../engine/teams.js';
import { notifyStateChange, sendEscalation } from './notify.js';
import { logEvent } from '../engine/history.js';

// A recovery approved during the current at-risk period means someone is already acting,
// so the "still at risk" escalation is not needed.
async function recoveryApprovedSince(c) {
  const ivs = await interventionsForCommitment(c.id);
  return ivs.some((iv) => ['approved', 'executing', 'done'].includes(iv.status)
    && iv.approvedAt && iv.approvedAt >= c.atRiskSince);
}

// Commitments upstream of this one: this deliverable is one of their dependent issues, or is
// downstream of their deliverable through Blocks links (up to 3 hops). Uses the issue index rows
// written by putCommitment, so no extra Jira calls.
async function upstreamOf(c) {
  const refs = (await recordsForIssue(c.deliverableIssueKey)).filter((r) => r.recordId !== c.id);
  const out = [];
  for (const r of refs) {
    const u = await getCommitment(r.recordId);
    if (u && u.confirmation === 'confirmed' && u.deliverableIssueKey !== c.deliverableIssueKey) {
      out.push({ id: u.id, team: teamsOf(u).provider.name, status: statusOf(u),
        deliverableIssueKey: u.deliverableIssueKey, committedDate: u.committedDate });
    }
  }
  return out;
}

// Commitments downstream of this one: their deliverable is one of the issues this one makes late.
async function downstreamIds(c) {
  const ids = new Set();
  for (const key of new Set([...(c.dependentIssueKeys ?? []), ...(c.impact ?? []).map((i) => i.issueKey)])) {
    for (const r of await recordsForIssue(key)) {
      if (r.recordType === 'commitment' && r.recordId !== c.id) {
        const d = await getCommitment(r.recordId);
        if (d?.deliverableIssueKey === key) ids.add(d.id);
      }
    }
  }
  return [...ids];
}

// cascade: when this commitment's risk changes, re-evaluate the commitments that depend on it once
// (one level only, so a cycle of Blocks links cannot loop).
export async function reevaluate(commitmentId, today = new Date().toISOString().slice(0, 10), { cascade = true } = {}) {
  const c = await getCommitment(commitmentId);
  if (!c) return;
  const graph = await buildGraph(c.deliverableIssueKey, 'app');   // fresh state: event order doesn't matter
  const issue = graph[c.deliverableIssueKey];
  if (!issue) return;                                             // deleted or app lost access
  const r = evaluateCommitment(c, graph, issue, today);
  const changed = r.risk !== c.risk;
  const statusBefore = c.lastEvaluatedAt ? statusOf(c) : null;   // null: first evaluation, nothing to compare
  const now = new Date();

  // Track when the current at-risk period began, for the "still at risk after N hours" escalation.
  if (r.risk === 'at_risk' && (c.risk !== 'at_risk' || !c.atRiskSince)) c.atRiskSince = now.toISOString();
  if (r.risk !== 'at_risk') delete c.atRiskSince;

  Object.assign(c, { risk: r.risk, riskReasons: r.reasons, impact: r.impact, signals: r.signals ?? [],
    forecast: r.forecast, lifecycle: r.lifecycle ?? c.lifecycle, lastEvaluatedAt: now.toISOString(),
    // What the deliverable looks like in Jira, for the board's "what if it slips" view and nudges
    remainingDays: issue.remainingDays ?? null, releases: issue.releases ?? [], issueUpdatedOn: issue.updatedOn ?? null });

  // History: one entry each time the promise's health changes (on track -> at risk -> delivered ...).
  const statusAfter = statusOf(c);
  if (statusBefore && statusBefore !== statusAfter) {
    logEvent(c, 'status', { from: statusBefore, to: statusAfter, reasons: r.reasons ?? [] }, now.toISOString());
  }

  // Teams from Jira's Team field: the deliverable's team provides; the first waiting issue with a
  // different team receives. Used when nobody set the team on the commitment.
  c.jiraProviderTeam = issue.team ?? null;
  const waiting = [...(c.dependentIssueKeys ?? []), ...(r.impact ?? []).map((i) => i.issueKey)];
  c.jiraRecipientTeam = waiting.map((k) => graph[k]?.team)
    .find((t) => t && t.name !== issue.team?.name) ?? null;
  c.upstream = await upstreamOf(c);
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

  if (cascade && changed) {
    for (const id of await downstreamIds(c)) {
      try { await reevaluate(id, today, { cascade: false }); }
      catch (e) { console.error(`Covenant: cascade re-evaluation of ${id} failed`, e); }
    }
  }
  return c;
}
