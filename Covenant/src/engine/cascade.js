import { addDays, daysBetween } from './dates.js';
import { chainsOf, teamsOf } from './teams.js';

// Knock-on changes when a promise's date moves ("change set").
//
// When one promise moves to a later date, the promises that wait on it may no longer fit: the
// waiting team still needs its own remaining work after the upstream promise lands. Rather than
// accepting one change and letting every downstream promise turn red (and every owner get a
// separate comment), Covenant plans the whole set first, lets a person review it, and applies it
// with ONE confirmation and ONE summary comment.
//
// Model (the same one as the "What if it slips" view, but on the AGREED dates):
//   * The root promise lands on its new date.
//   * A promise downstream can finish at the earliest one working step later: its deliverable's
//     remaining estimate in days, or 1 day without one. When that is after its committed date, its
//     committed date should move to that day. Several upstream promises: the latest one counts.
//   * A promise with enough slack absorbs the change, and nothing below it moves.
//   * Only confirmed, open promises the person can see take part.
//
// How each knock-on change is carried out, decided per promise:
//   apply    the person confirming is a project admin of that promise's project, or is the side
//            waiting for it (the recorder): they may agree to wait longer, so it moves at once
//   propose  anyone else: it becomes a proposed change on that promise, which its other side
//            accepts or rejects as usual (marked as following from the root change)
//   skip     it already has a change waiting for an answer: that one has to be settled first
//
// Pure (no Forge calls), so it is unit tested and can run in the browser for previews.

export const MAX_DEPTH = 6;

// commitments: every commitment the person can see (with remainingDays, dependentIssueKeys,
//              impact, capturedBy, ownerId, pendingChange, releases, projectKey)
// rootId:      the promise whose date changes; newDate: its new committed date (YYYY-MM-DD)
// opts.me:     account id of the person confirming
// opts.isAdmin(projectKey): true when that person administers the project
// opts.dueDates: { issueKey: 'YYYY-MM-DD' | null }, the current Jira due dates, when known
export function planCascade(commitments, rootId, newDate, { me = null, isAdmin = () => false, dueDates = {}, maxDepth = MAX_DEPTH } = {}) {
  const live = commitments.filter((c) => !c.restricted && c.lifecycle !== 'fulfilled' && c.committedDate);
  const root = live.find((c) => c.id === rootId);
  if (!root || !newDate) return null;
  const open = live.filter((c) => c.id === rootId || c.confirmation === 'confirmed');

  // upstream id -> the promises that wait on it
  const down = new Map();
  for (const ch of chainsOf(open)) {
    if (!down.has(ch.upstream.id)) down.set(ch.upstream.id, []);
    if (!down.get(ch.upstream.id).some((d) => d.id === ch.downstream.id)) down.get(ch.upstream.id).push(ch.downstream);
  }

  const lands = new Map([[root.id, newDate]]);   // id -> date it lands on in the new plan
  const via = new Map();
  const order = [];                              // downstream ids, in the order they were reached
  let frontier = [root.id];
  for (let depth = 0; depth < maxDepth && frontier.length; depth += 1) {
    const next = [];
    for (const upId of frontier) {
      for (const d of down.get(upId) ?? []) {
        if (d.id === root.id) continue;                                 // a loop back to the start
        const earliest = addDays(lands.get(upId), Math.max(1, Math.round(d.remainingDays ?? 1)));
        if (earliest <= d.committedDate) continue;                      // enough slack: absorbed
        if (lands.has(d.id) && lands.get(d.id) >= earliest) continue;   // already moved at least this far
        if (!lands.has(d.id)) order.push(d.id);
        lands.set(d.id, earliest);
        via.set(d.id, upId);
        next.push(d.id);
      }
    }
    frontier = next;
  }

  const byId = new Map(open.map((c) => [c.id, c]));
  const promises = order.map((id) => {
    const c = byId.get(id);
    const t = teamsOf(c);
    const mode = c.pendingChange ? 'skip' : (isAdmin(c.projectKey) || (me && me === c.capturedBy)) ? 'apply' : 'propose';
    return {
      id, deliverableIssueKey: c.deliverableIssueKey, statement: c.statement, projectKey: c.projectKey,
      provider: t.provider.name, recipient: t.recipient.name, criticality: c.criticality ?? 'normal',
      oldDate: c.committedDate, newDate: lands.get(id), movesBy: daysBetween(c.committedDate, lands.get(id)),
      via: byId.get(via.get(id))?.deliverableIssueKey ?? null,
      ownerId: c.ownerId ?? null, capturedBy: c.capturedBy ?? null, mode,
      ...(mode === 'skip' ? { note: 'already has a change waiting for an answer' } : {}),
      ...(mode === 'propose' ? { answeredBy: [c.ownerId, c.capturedBy].filter((x) => x && x !== me) } : {}),
    };
  });

  // Jira due dates that end up before the date their promise now lands on: moving them keeps Jira
  // and the promises telling the same story (and stops the forecast reading as already late).
  const tasks = [];
  for (const [id, date] of lands) {
    const key = byId.get(id).deliverableIssueKey;
    const due = dueDates[key];
    if (due && due < date && !tasks.some((t) => t.key === key)) tasks.push({ key, oldDue: due, newDue: date, forCommitmentId: id });
  }

  // Jira releases (fix versions) that would now ship late; information only.
  const releases = new Map();
  for (const [id, date] of lands) {
    for (const r of byId.get(id).releases ?? []) {
      if (!r.releaseDate || date <= r.releaseDate) continue;
      const lateBy = daysBetween(r.releaseDate, date);
      if (!releases.has(r.name) || releases.get(r.name).lateBy < lateBy) {
        releases.set(r.name, { name: r.name, releaseDate: r.releaseDate, lateBy, via: byId.get(id).deliverableIssueKey });
      }
    }
  }

  // Everyone on either side of a promise that moves, told once in a single comment.
  const notify = [...new Set([root.ownerId, root.capturedBy, root.pendingChange?.proposedBy,
    ...promises.flatMap((p) => [p.ownerId, p.capturedBy])].filter((x) => x && x !== me))];

  return {
    root: { id: root.id, deliverableIssueKey: root.deliverableIssueKey, statement: root.statement,
      oldDate: root.committedDate, newDate, movesBy: daysBetween(root.committedDate, newDate) },
    promises,
    tasks,
    releases: [...releases.values()].sort((a, b) => b.lateBy - a.lateBy),
    notify,
    counts: { apply: promises.filter((p) => p.mode === 'apply').length,
      propose: promises.filter((p) => p.mode === 'propose').length,
      skip: promises.filter((p) => p.mode === 'skip').length, tasks: tasks.length },
  };
}
