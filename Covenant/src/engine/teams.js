// Team dependency map: who has promised what to whom, and how healthy those promises are.
// Pure functions (no Forge calls), so the map can be unit-tested and built anywhere.
//
// A commitment links two teams:
//   provider  - the team that made the promise
//   recipient - the team waiting for it
// Each side is resolved from what a person set on the commitment first, then from Jira's Team
// field (on the deliverable for the provider, on the waiting issues for the recipient).
// A chain links two commitments: when one commitment's deliverable blocks another's, the second
// promise depends on the first.

const UNKNOWN_PROVIDER = 'Unassigned team';
const UNKNOWN_RECIPIENT = 'Unspecified team';

export const teamKey = (name) => String(name ?? '').trim().toLowerCase();
// Label-safe form of a team name, for "team-<slug>" Jira labels (Jira labels cannot contain spaces).
export const teamSlug = (name) => String(name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

const clean = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

// Resolves both teams of a commitment, with where each name came from.
export function teamsOf(c) {
  const providerName = clean(c.providerTeam) ?? clean(c.jiraProviderTeam?.name);
  const recipientName = clean(c.recipientTeam) ?? clean(c.jiraRecipientTeam?.name);
  return {
    provider: { name: providerName ?? UNKNOWN_PROVIDER, known: Boolean(providerName),
      source: clean(c.providerTeam) ? 'set on commitment' : providerName ? 'Jira Team field' : null },
    recipient: { name: recipientName ?? UNKNOWN_RECIPIENT, known: Boolean(recipientName),
      source: clean(c.recipientTeam) ? 'set on commitment' : recipientName ? 'Jira Team field' : null },
  };
}

// Health bucket used for counting: breached beats at risk beats unknown beats on track.
export function statusOf(c) {
  if (c.confirmation !== 'confirmed') return 'proposed';
  if (c.lifecycle === 'fulfilled') return 'delivered';
  if (c.lifecycle === 'breached') return 'breached';
  if (c.risk === 'at_risk') return 'at_risk';
  if (c.risk === 'on_track') return 'on_track';
  return 'unknown';
}
export const STATUSES = ['on_track', 'at_risk', 'breached', 'unknown', 'delivered', 'proposed'];
const emptyCounts = () => Object.fromEntries([...STATUSES.map((s) => [s, 0]), ['total', 0]]);

// Commitments whose deliverable is affected by another commitment's deliverable (through Blocks
// links, up to 3 hops) depend on it. `impact` is the downstream list the risk engine stores.
export function chainsOf(commitments) {
  const byDeliverable = new Map();
  for (const c of commitments) {
    if (!byDeliverable.has(c.deliverableIssueKey)) byDeliverable.set(c.deliverableIssueKey, []);
    byDeliverable.get(c.deliverableIssueKey).push(c);
  }
  const chains = [];
  for (const up of commitments) {
    const downstreamKeys = new Set([...(up.impact ?? []).map((i) => i.issueKey), ...(up.dependentIssueKeys ?? [])]);
    for (const key of downstreamKeys) {
      for (const down of byDeliverable.get(key) ?? []) {
        if (down.id !== up.id) chains.push({ upstream: up, downstream: down, viaIssueKey: key });
      }
    }
  }
  return chains;
}

// Builds the whole map. Proposed (not yet confirmed) commitments are included with status
// 'proposed': they show a dependency someone has announced, but they never count as at risk.
//   edges: one per provider -> recipient pair, with counts by status, the most urgent commitment
//          and the next due date
//   teams: one per team, with what it owes and what it is owed
//   chains: commitment -> commitment dependencies, with both teams
export function buildTeamMap(commitments) {
  const confirmed = commitments.filter((c) => c.confirmation === 'confirmed');
  const listed = commitments;
  const edges = new Map();
  const teams = new Map();
  const team = (name) => {
    const k = teamKey(name);
    if (!teams.has(k)) teams.set(k, { key: k, name, owes: emptyCounts(), owed: emptyCounts(), maxUrgency: 0 });
    return teams.get(k);
  };

  for (const c of listed) {
    const { provider, recipient } = teamsOf(c);
    const status = statusOf(c);
    const urgency = c.urgency?.score ?? 0;
    const k = `${teamKey(provider.name)}->${teamKey(recipient.name)}`;
    if (!edges.has(k)) {
      edges.set(k, { key: k, from: provider.name, to: recipient.name, counts: emptyCounts(),
        maxUrgency: 0, mostUrgent: null, nextDue: null, commitments: [] });
    }
    const e = edges.get(k);
    e.counts[status] += 1;
    e.counts.total += 1;
    if (!e.mostUrgent || urgency > e.maxUrgency) { e.maxUrgency = urgency; e.mostUrgent = c.urgency ?? null; }
    if (!['delivered', 'proposed'].includes(status) && c.committedDate && (!e.nextDue || c.committedDate < e.nextDue)) e.nextDue = c.committedDate;
    e.commitments.push({ id: c.id, statement: c.statement, deliverableIssueKey: c.deliverableIssueKey,
      committedDate: c.committedDate, status, urgency: c.urgency ?? null });

    const p = team(provider.name);
    const r = team(recipient.name);
    p.owes[status] += 1; p.owes.total += 1;
    r.owed[status] += 1; r.owed.total += 1;
    p.maxUrgency = Math.max(p.maxUrgency, urgency);
  }

  const chains = chainsOf(listed).map(({ upstream, downstream, viaIssueKey }) => ({
    upstream: { id: upstream.id, team: teamsOf(upstream).provider.name, deliverableIssueKey: upstream.deliverableIssueKey,
      status: statusOf(upstream), statement: upstream.statement },
    downstream: { id: downstream.id, team: teamsOf(downstream).provider.name,
      recipient: teamsOf(downstream).recipient.name, deliverableIssueKey: downstream.deliverableIssueKey,
      status: statusOf(downstream), statement: downstream.statement },
    viaIssueKey,
  }));

  const troubled = (x) => x.counts.at_risk + x.counts.breached;
  return {
    edges: [...edges.values()].sort((a, b) => troubled(b) - troubled(a) || b.maxUrgency - a.maxUrgency),
    teams: [...teams.values()].sort((a, b) => (b.owes.at_risk + b.owes.breached) - (a.owes.at_risk + a.owes.breached)
      || b.owes.total - a.owes.total),
    chains,
    totals: { commitments: confirmed.length, proposed: commitments.length - confirmed.length },
  };
}

// The part of the map that involves one team, for the agent ("what does Platform owe?").
export function mapForTeam(map, name) {
  const k = teamKey(name);
  return {
    team: map.teams.find((t) => t.key === k) ?? null,
    owes: map.edges.filter((e) => teamKey(e.from) === k),
    owed: map.edges.filter((e) => teamKey(e.to) === k),
    chains: map.chains.filter((ch) => teamKey(ch.upstream.team) === k || teamKey(ch.downstream.team) === k
      || teamKey(ch.downstream.recipient) === k),
  };
}

// ---------- filters (shared by the project page and the team dependencies page) ----------

const URGENCY_RANK = { none: 0, low: 1, medium: 2, high: 3, critical: 4 };
const DAY_MS = 86_400_000;
const daysUntil = (today, date) => Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY_MS);

// Default filters: everything visible.
export const NO_FILTERS = Object.freeze({
  team: null, statuses: [], minUrgency: null, due: null, search: '', project: null, includeProposed: true,
});

// Keeps the commitments that match every active filter.
//   team:            team name; matches the providing or the waiting team
//   statuses:        any of statusOf() values; empty = all
//   minUrgency:      'low' | 'medium' | 'high' | 'critical' (at least this urgent)
//   due:             'overdue' | '7' | '14' | '30' (due within N days, or overdue); delivered ones excluded
//   search:          text found in the statement, an issue key, or a team name
//   project:         project key
//   includeProposed: false hides commitments that are not confirmed yet
export function filterCommitments(commitments, filters = NO_FILTERS, today = new Date().toISOString().slice(0, 10)) {
  const f = { ...NO_FILTERS, ...filters };
  const team = f.team ? teamKey(f.team) : null;
  const search = String(f.search ?? '').trim().toLowerCase();
  return commitments.filter((c) => {
    if (c.restricted) return false;
    const status = statusOf(c);
    if (!f.includeProposed && status === 'proposed') return false;
    if (f.statuses?.length && !f.statuses.includes(status)) return false;
    if (f.project && c.projectKey !== f.project) return false;
    const { provider, recipient } = teamsOf(c);
    if (team && teamKey(provider.name) !== team && teamKey(recipient.name) !== team) return false;
    if (f.minUrgency && (URGENCY_RANK[c.urgency?.level ?? 'none'] ?? 0) < URGENCY_RANK[f.minUrgency]) return false;
    if (f.due) {
      if (!c.committedDate || ['delivered', 'proposed'].includes(status)) return false;
      const left = daysUntil(today, c.committedDate);
      if (f.due === 'overdue' ? left >= 0 : left > Number(f.due)) return false;
    }
    if (search) {
      const hay = [c.statement, c.deliverableIssueKey, ...(c.dependentIssueKeys ?? []), provider.name, recipient.name]
        .filter(Boolean).join(' ').toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });
}

// Counts how many filters are active, for the "Clear filters (n)" button.
export const activeFilterCount = (filters) => {
  const f = { ...NO_FILTERS, ...filters };
  return [f.team, f.statuses?.length, f.minUrgency, f.due, String(f.search ?? '').trim(), f.project,
    f.includeProposed === false].filter(Boolean).length;
};
