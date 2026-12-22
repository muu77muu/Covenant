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

// Generic roles in a development team. A task labelled "team-<role>" (for example
// team-frontend-developer) belongs to that role even before any promise names it, so the board, the
// maps and the suggestions show the role, never a person's name.
export const GENERIC_ROLES = ['Product manager', 'Product owner', 'Designer', 'Tech lead', 'Engineering manager',
  'Backend developer', 'Frontend developer', 'Full-stack developer', 'Mobile developer', 'QA engineer',
  'DevOps engineer', 'Site reliability engineer', 'Data engineer', 'Security engineer', 'Support engineer', 'Scrum master'];
const ACRONYMS = new Set(['qa', 'ui', 'ux', 'api', 'sre', 'it', 'ml', 'ai']);

// The role (team) a set of Jira labels names, or null: a "team-<slug>" label matched against the
// teams promises already use, then the generic roles, else the label read back as words
// ("team-data-platform" -> "Data platform").
export function roleFromLabels(labels, knownTeams = []) {
  const slugs = (labels ?? []).filter((l) => typeof l === 'string' && l.startsWith('team-')).map((l) => l.slice(5)).filter(Boolean);
  if (!slugs.length) return null;
  for (const list of [knownTeams, GENERIC_ROLES]) {
    const hit = list.find((t) => t && slugs.includes(teamSlug(t)));
    if (hit) return hit;
  }
  const words = slugs[0].split('-').filter(Boolean).map((w) => (ACRONYMS.has(w) ? w.toUpperCase() : w));
  return words.length ? words[0].charAt(0).toUpperCase() + words[0].slice(1) + (words.length > 1 ? ` ${words.slice(1).join(' ')}` : '') : null;
}

const clean = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

// Resolves both teams of a commitment, with where each name came from. The provider falls back to
// the owning team Teamwork Graph reported for the deliverable (c.graphEvidence, saved the last time
// a person's request read the graph; see engine/graphEvidence.js).
export function teamsOf(c) {
  const graphTeam = clean(c.graphEvidence?.owningTeams?.find((t) => t.name)?.name);
  const providerName = clean(c.providerTeam) ?? clean(c.jiraProviderTeam?.name) ?? graphTeam;
  const recipientName = clean(c.recipientTeam) ?? clean(c.jiraRecipientTeam?.name);
  const providerSource = clean(c.providerTeam) ? 'set on commitment'
    : clean(c.jiraProviderTeam?.name) ? 'Jira Team field' : graphTeam ? 'Teamwork Graph' : null;
  return {
    provider: { name: providerName ?? UNKNOWN_PROVIDER, known: Boolean(providerName), source: providerSource },
    recipient: { name: recipientName ?? UNKNOWN_RECIPIENT, known: Boolean(recipientName),
      source: clean(c.recipientTeam) ? 'set on commitment' : recipientName ? 'Jira Team field' : null },
  };
}

// Health bucket used for counting: breached beats at risk beats on track.
export function statusOf(c) {
  if (c.confirmation !== 'confirmed') return 'proposed';
  if (c.lifecycle === 'fulfilled') return 'delivered';
  if (c.lifecycle === 'breached') return 'breached';
  if (c.risk === 'at_risk') return 'at_risk';
  // A confirmed promise with nothing saying it is late (including one not scored yet, or one with
  // no due date to check) counts as on track: there is no separate "unknown" status.
  return 'on_track';
}
export const STATUSES = ['on_track', 'at_risk', 'breached', 'delivered', 'proposed'];

// The one rule for the two warnings, used by the map, the board and the issue panel alike:
//   'critical' (red circle):     the date passed without delivery, or the promise is at risk AND its
//                                urgency is critical
//   'at_risk'  (yellow triangle): at risk, urgency below critical
//   null:                        no warning (on track, delivered or not confirmed yet), whatever the
//                                urgency score; a high score on a healthy promise only makes it bold
export function alertFrom(status, urgencyLevel) {
  if (status === 'breached' || (status === 'at_risk' && urgencyLevel === 'critical')) return 'critical';
  return status === 'at_risk' ? 'at_risk' : null;
}
export const alertOf = (c) => alertFrom(statusOf(c), c.urgency?.level);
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
      status: statusOf(upstream), urgency: upstream.urgency?.level ?? null, statement: upstream.statement },
    downstream: { id: downstream.id, team: teamsOf(downstream).provider.name,
      recipient: teamsOf(downstream).recipient.name, deliverableIssueKey: downstream.deliverableIssueKey,
      status: statusOf(downstream), urgency: downstream.urgency?.level ?? null, statement: downstream.statement },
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
// ---------- circular promises (loops) ----------

// Groups of nodes that all depend on each other: from any member you can follow arrows to every
// other member and back (strongly connected components, Tarjan's algorithm). Only groups of two or
// more are returned: these are the "loops", where no member can finish first.
//   ids: node ids; edges: [{ from, to }]
export function loopsOf(ids, edges) {
  const out = {};
  for (const e of edges) if (e.from !== e.to) (out[e.from] ??= []).push(e.to);
  let counter = 0;
  const index = {}; const low = {}; const onStack = new Set(); const stack = []; const found = [];
  const visit = (v) => {
    index[v] = counter; low[v] = counter; counter += 1;
    stack.push(v); onStack.add(v);
    for (const w of out[v] ?? []) {
      if (index[w] === undefined) { visit(w); low[v] = Math.min(low[v], low[w]); }
      else if (onStack.has(w)) low[v] = Math.min(low[v], index[w]);
    }
    if (low[v] === index[v]) {
      const group = [];
      let w;
      do { w = stack.pop(); onStack.delete(w); group.push(w); } while (w !== v);
      if (group.length > 1) found.push(group);
    }
  };
  for (const id of [...ids].sort()) if (index[id] === undefined) visit(id);
  return found.map((gr) => orderLoop(gr, edges));
}

// The members of a loop in the order you meet them following its arrows, starting from the member
// most arrows enter from outside (where the work comes in). Used for the map and for titles such as
// "A → B → C → A".
export function orderLoop(members, edges) {
  const set = new Set(members);
  const inside = edges.filter((e) => set.has(e.from) && set.has(e.to));
  const entries = (id) => edges.filter((e) => e.to === id && !set.has(e.from)).length;
  const start = [...members].sort((a, b) => entries(b) - entries(a) || String(a).localeCompare(String(b)))[0];
  const order = [start]; const seen = new Set([start]);
  while (order.length < members.length) {
    // next: an unvisited member the newest visited one points at; else any one a visited member points at
    let next;
    for (let i = order.length - 1; i >= 0 && !next; i -= 1) {
      next = inside.filter((e) => e.from === order[i] && !seen.has(e.to)).map((e) => e.to).sort()[0];
    }
    next ??= members.filter((m) => !seen.has(m)).sort()[0];
    order.push(next); seen.add(next);
  }
  return order;
}

// Loops between teams: [{ id, keys, names, title, commitmentIds }], where commitmentIds are the
// promises between two members of the loop.
export function teamLoops(commitments) {
  const names = {};
  const edges = commitments.map((c) => {
    const { provider, recipient } = teamsOf(c);
    names[teamKey(provider.name)] ??= provider.name; names[teamKey(recipient.name)] ??= recipient.name;
    return { from: teamKey(provider.name), to: teamKey(recipient.name), id: c.id };
  });
  return loopsOf(Object.keys(names), edges).map((keys) => {
    const set = new Set(keys);
    const list = keys.map((k) => names[k]);
    return { id: keys.join('|'), keys, names: list, title: [...list, list[0]].join(' → '),
      commitmentIds: edges.filter((e) => set.has(e.from) && set.has(e.to)).map((e) => e.id) };
  });
}

// The cheapest way out of a loop. Every arrow inside the loop is a candidate: re-planning its
// promises (let the waiting team start without them, or move their date) removes that arrow. The
// best candidate breaks the loop completely, costs the least (fewer and less critical promises), and
// is due latest, so there is the most time to re-plan it.
//   loop: one entry of teamLoops(); commitments: the commitments it was built from
// Returns { from, to, commitmentIds, breaks, cost, text } or null.
const CRIT_COST = { low: 0.6, normal: 1, high: 1.3, critical: 1.6 };
export function loopWayOut(loop, commitments) {
  const inLoop = commitments.filter((c) => loop.commitmentIds.includes(c.id));
  const pairs = new Map();
  for (const c of inLoop) {
    const { provider, recipient } = teamsOf(c);
    const k = `${teamKey(provider.name)}->${teamKey(recipient.name)}`;
    if (!pairs.has(k)) pairs.set(k, { from: provider.name, to: recipient.name, fromKey: teamKey(provider.name), toKey: teamKey(recipient.name), list: [] });
    pairs.get(k).list.push(c);
  }
  const edges = [...pairs.values()].map((p) => ({ from: p.fromKey, to: p.toKey }));
  const options = [...pairs.values()].map((p) => {
    const rest = edges.filter((e) => !(e.from === p.fromKey && e.to === p.toKey));
    const remaining = loopsOf(loop.keys, rest).length;
    return { from: p.from, to: p.to, commitmentIds: p.list.map((c) => c.id), breaks: remaining === 0, remaining,
      cost: Math.round(p.list.reduce((s, c) => s + (CRIT_COST[c.criticality] ?? 1), 0) * 10) / 10,
      latestDue: p.list.map((c) => c.committedDate ?? '').sort().pop() ?? '',
      issues: p.list.map((c) => c.deliverableIssueKey) };
  });
  options.sort((a, b) => a.remaining - b.remaining || a.cost - b.cost || b.latestDue.localeCompare(a.latestDue));
  const best = options[0];
  if (!best) return null;
  const n = best.commitmentIds.length;
  return { ...best,
    text: `Cheapest way out: re-plan the ${n === 1 ? 'promise' : `${n} promises`} from ${best.from} to ${best.to} `
      + `(${best.issues.join(', ')}). Let ${best.to} start without waiting for ${n === 1 ? 'it' : 'them'} (agree an interface, `
      + `review a design on paper, or use mock data), or move the date${n === 1 ? '' : 's'}.`
      + (best.breaks ? '' : ' That leaves a smaller loop to untangle next.') };
}

// Teams carrying too much: many open promises due soon, some of them already slipping. A team in
// this state usually drops the next promise too, so it is worth moving work or adding help early.
//   window: days ahead that count as "due soon" (overdue ones count too)
export function overloadedTeams(commitments, today, { window = 14, dueSoon: minDue = 3, troubled: minTroubled = 3 } = {}) {
  const per = new Map();
  for (const c of commitments) {
    if (c.restricted || c.confirmation !== 'confirmed' || c.lifecycle === 'fulfilled') continue;
    const name = teamsOf(c).provider.name;
    if (!per.has(name)) per.set(name, { team: name, open: 0, dueSoon: 0, troubled: 0, ids: [] });
    const t = per.get(name);
    t.open += 1; t.ids.push(c.id);
    if (c.committedDate && daysUntil(today, c.committedDate) <= window) t.dueSoon += 1;
    if (['at_risk', 'breached'].includes(statusOf(c))) t.troubled += 1;
  }
  return [...per.values()]
    .filter((t) => (t.dueSoon >= minDue && t.troubled >= 1) || t.troubled >= minTroubled)
    .sort((a, b) => b.troubled - a.troubled || b.dueSoon - a.dueSoon);
}

export const NO_FILTERS = Object.freeze({
  team: null, statuses: [], minUrgency: null, due: null, search: '', project: null, includeProposed: true, includeDelivered: true, inLoop: false,
  owner: null, changePending: false, recordedBy: null,
});

// Keeps the commitments that match every active filter.
//   team:            team name; matches the providing or the waiting team
//   statuses:        any of statusOf() values; empty = all
//   minUrgency:      'low' | 'medium' | 'high' | 'critical' (at least this urgent)
//   due:             'overdue' | '7' | '14' | '30' (due within N days, or overdue); delivered ones excluded
//   search:          text found in the statement, an issue key, or a team name
//   project:         project key
//   includeProposed: false hides commitments that are not confirmed yet
//   includeDelivered: false hides commitments that are already delivered
//   inLoop:          true keeps only promises inside a loop (circular dependency) between teams
//   owner:           account id; keeps the promises this person owns ("My promises")
//   changePending:   true keeps promises with a proposed change waiting for an answer
//   recordedBy:      account id; keeps promises this person recorded and someone else owns
//                    ("Promised to me": the person is the side waiting for it)
export function filterCommitments(commitments, filters = NO_FILTERS, today = new Date().toISOString().slice(0, 10)) {
  const f = { ...NO_FILTERS, ...filters };
  const inLoop = f.inLoop ? new Set(teamLoops(commitments.filter((c) => !c.restricted)).flatMap((l) => l.commitmentIds)) : null;
  const team = f.team ? teamKey(f.team) : null;
  const search = String(f.search ?? '').trim().toLowerCase();
  return commitments.filter((c) => {
    if (c.restricted) return false;
    if (inLoop && !inLoop.has(c.id)) return false;
    if (f.owner && c.ownerId !== f.owner) return false;
    if (f.changePending && !c.pendingChange) return false;
    if (f.recordedBy && (c.capturedBy !== f.recordedBy || c.ownerId === f.recordedBy)) return false;
    const status = statusOf(c);
    if (!f.includeProposed && status === 'proposed') return false;
    if (!f.includeDelivered && status === 'delivered') return false;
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
    f.includeProposed === false, f.includeDelivered === false, f.inLoop, f.owner, f.changePending, f.recordedBy].filter(Boolean).length;
};
