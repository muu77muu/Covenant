import { putCommitment, getCommitment } from '../adapters/store.js';
import { deliveryContext } from '../adapters/teamworkGraph.js';
import { reevaluate } from '../triggers/evaluate.js';
import { snapshotFrom, snapshotChanged, graphSignals, describeGraphSignal, graphTeamOf } from '../engine/graphEvidence.js';
import { teamsOf, statusOf } from '../engine/teams.js';
import { daysBetween } from '../engine/dates.js';

// Delivery evidence from Teamwork Graph, shared by the issue panel, the board ("Check delivery
// evidence") and the Rovo agent (check-delivery-evidence, investigate-risk).
//
// Teamwork Graph is read AS THE USER, so these functions must run inside a user's request. What
// they learn is saved on the commitment (c.graphEvidence) so the risk engine, the daily job and the
// team map can use it later without a user (engine/graphEvidence.js explains the rules).

export const MAX_CHECKS = 10;        // graph lookups per request (two queries each)
export const CHECK_WINDOW_DAYS = 14; // "due soon" for the board and the agent scan

// Saves the snapshot from one deliveryContext() result on the commitment when it says something
// new, then re-scores the promise so the graph signals show up at once. Returns the saved snapshot
// (or the existing one when nothing changed).
export async function saveEvidence(c, ctx) {
  const next = snapshotFrom(ctx);
  if (!snapshotChanged(c.graphEvidence, next)) return c.graphEvidence ?? null;
  const fresh = (await getCommitment(c.id)) ?? c;   // re-read: the caller's copy may be older
  fresh.graphEvidence = next;
  await putCommitment(fresh);
  await reevaluate(fresh.id, undefined, { cascade: false });
  c.graphEvidence = next;
  return next;
}

// Open, confirmed promises due within the window, soonest first: the ones where missing code
// activity matters.
export function dueSoon(commitments, today, windowDays = CHECK_WINDOW_DAYS) {
  return commitments
    .filter((c) => c.confirmation === 'confirmed' && c.lifecycle !== 'fulfilled' && c.committedDate)
    .filter((c) => { const d = daysBetween(today, c.committedDate); return d >= -3 && d <= windowDays; })
    .sort((a, b) => a.committedDate.localeCompare(b.committedDate));
}

// Reads Teamwork Graph for up to MAX_CHECKS promises (the caller has already redacted the list for
// the user), saves what it finds, and returns one row per promise for the board or the agent.
export async function checkEvidence(commitments, cloudId, today = new Date().toISOString().slice(0, 10)) {
  const picked = commitments.slice(0, MAX_CHECKS);
  const byIssue = new Map();   // one graph lookup per deliverable, even if several promises share it
  const rows = [];
  let configured = true;
  const errors = new Set();
  for (const c of picked) {
    if (!byIssue.has(c.deliverableIssueKey)) {
      byIssue.set(c.deliverableIssueKey, await deliveryContext({ cloudId, issueKey: c.deliverableIssueKey }));
    }
    const ctx = byIssue.get(c.deliverableIssueKey);
    if (!ctx.configured) { configured = false; continue; }
    for (const e of ctx.errors ?? []) errors.add(e);
    await saveEvidence(c, ctx);
    // Compare the graph's owning team with the team a person or Jira named (not with the graph's own).
    const { provider } = teamsOf(c);
    const named = provider.known && provider.source !== 'Teamwork Graph' ? provider.name : null;
    const signals = graphSignals(c, today, named);
    rows.push({
      commitmentId: c.id, statement: c.statement, deliverableIssueKey: c.deliverableIssueKey,
      committedDate: c.committedDate, status: statusOf(c),
      owningTeam: graphTeamOf(c), promisingTeam: provider.name,
      activity: c.graphEvidence?.activity ?? null,
      flags: signals.map(describeGraphSignal),
    });
  }
  return {
    configured,
    checked: rows.length,
    skipped: Math.max(commitments.length - picked.length, 0),
    flagged: rows.filter((r) => r.flags.length).length,
    rows,
    ...(errors.size ? { errors: [...errors] } : {}),
    ...(configured ? {} : { note: 'Teamwork Graph query keys are not set for this app (TWG_TEAMS_QUERY_KEY, TWG_ACTIVITY_QUERY_KEY).' }),
  };
}
