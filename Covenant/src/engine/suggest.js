import { teamOfTask } from './graphLayout.js';
import { teamsOf } from './teams.js';

// Suggested promises: Jira already knows many hand-offs between teams as "Blocks" links. When the
// blocking issue and the blocked issue belong to different teams (or different people, or different
// projects) and no promise covers that link yet, Covenant suggests recording one. That saves typing
// promises in by hand and finds the hand-offs nobody agreed on.
// Pure, so it can be unit-tested; the resolver (getSuggestions in src/resolvers/board.js) reads the
// issues from Jira as the user.

export const MAX_SUGGESTIONS = 25;

// issues: [{ key, summary, dueDate, projectKey, team, labels, assignee, resolved, blocks: [key] }]
// commitments: existing commitments (any status); dismissed: ["A-1>A-2", ...]
// Returns [{ id, deliverable, waiting, providerTeam, recipientTeam, why, suggestedDate, ... }]
export function suggestCommitments(issues, commitments, dismissed = []) {
  const byKey = new Map(issues.map((i) => [i.key, i]));
  const covered = new Set();
  for (const c of commitments) {
    for (const w of c.dependentIssueKeys ?? []) covered.add(`${c.deliverableIssueKey}>${w}`);
  }
  const skip = new Set(dismissed);
  // Team names already used by promises, so "team-backend-developer" labels map back to a name.
  const knownTeams = [...new Set(commitments.flatMap((c) => { const t = teamsOf(c); return [t.provider.name, t.recipient.name]; }))];
  const teamOf = (i) => teamOfTask(i.key, i, commitments, knownTeams);

  const out = [];
  for (const a of issues) {
    if (a.resolved) continue;
    for (const bKey of a.blocks ?? []) {
      const id = `${a.key}>${bKey}`;
      if (covered.has(id) || skip.has(id)) continue;
      const b = byKey.get(bKey);
      if (!b || b.resolved) continue;
      const ta = teamOf(a);
      const tb = teamOf(b);
      let why = null;
      if (ta && tb && ta !== tb) why = `${ta} blocks ${tb}`;
      else if (a.projectKey && b.projectKey && a.projectKey !== b.projectKey) why = `crosses projects ${a.projectKey} → ${b.projectKey}`;
      else if (!ta && !tb && a.assignee && b.assignee && a.assignee.accountId !== b.assignee.accountId) {
        // Roles are never replaced by a person's name: the wording asks for the role instead.
        why = 'different assignees, and Jira names no role for either task';
      }
      if (!why) continue;                                   // same team: an internal step, not a promise
      out.push({
        id, deliverable: a.key, deliverableSummary: a.summary, waiting: b.key, waitingSummary: b.summary,
        providerTeam: ta ?? null, recipientTeam: tb ?? null, why,
        ownerId: a.assignee?.accountId ?? null, ownerName: a.assignee?.displayName ?? null,
        // The deliverable's own due date is the natural date to promise; fall back to the day the
        // waiting issue is due.
        suggestedDate: a.dueDate ?? b.dueDate ?? null,
        waitingDue: b.dueDate ?? null,
        statement: `${ta ?? 'The providing role'} will deliver ${a.key} (${a.summary}) by `
          + `${a.dueDate ?? b.dueDate ?? 'the agreed date'}, so ${tb ?? 'the waiting role'} can continue ${b.key}.`,
      });
    }
  }
  // Soonest first: those are the hand-offs that matter this week.
  return out.sort((x, y) => (x.suggestedDate ?? '9999').localeCompare(y.suggestedDate ?? '9999')).slice(0, MAX_SUGGESTIONS);
}
