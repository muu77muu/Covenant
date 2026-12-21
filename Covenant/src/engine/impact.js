import { addDays, daysBetween, later } from './dates.js';
import { chainsOf, teamsOf } from './teams.js';

// "What if this promise slips N days?" Follows the chains between promises (one team's deliverable
// blocks another team's, see chainsOf) and shows which other promises and Jira releases would move.
// Pure, so the board computes it in the browser as the person changes N.
//
// Model, kept deliberately simple and explainable:
//   * A promise is expected on the later of its committed date and its forecast.
//   * A promise downstream still needs its own remaining work after the upstream one lands: the
//     Jira remaining estimate of its deliverable, or 1 day when there is none.
//   * It moves only when the upstream delay pushes it past its own expected date; it never moves
//     earlier. Several upstream promises: the latest one counts.

const expectedOn = (c) => (c.forecastOn && c.committedDate ? later(c.forecastOn, c.committedDate) : c.committedDate);
const lateBy = (c, date) => Math.max(0, daysBetween(c.committedDate, date));

// commitments: the board's commitments (with forecastOn, remainingDays, releases, impact, ...)
// Returns { root, affected: [...], releases: [...], highStakes } or null when the id is unknown.
export function slipImpact(commitments, rootId, days, maxDepth = 6) {
  const open = commitments.filter((c) => !c.restricted && c.lifecycle !== 'fulfilled' && c.committedDate);
  const root = open.find((c) => c.id === rootId);
  if (!root) return null;
  const n = Math.max(0, Math.round(Number(days) || 0));

  const down = new Map();   // upstream id -> downstream commitments
  for (const ch of chainsOf(open)) {
    if (!down.has(ch.upstream.id)) down.set(ch.upstream.id, []);
    if (!down.get(ch.upstream.id).some((d) => d.id === ch.downstream.id)) down.get(ch.upstream.id).push(ch.downstream);
  }

  const finish = new Map([[root.id, addDays(expectedOn(root), n)]]);
  const via = new Map();
  let frontier = [root.id];
  for (let depth = 0; depth < maxDepth && frontier.length; depth += 1) {
    const next = [];
    for (const upId of frontier) {
      for (const d of down.get(upId) ?? []) {
        if (d.id === root.id) continue;                        // a loop back to the start
        const earliest = addDays(finish.get(upId), d.remainingDays ?? 1);
        const moved = later(expectedOn(d), earliest);
        if (moved === expectedOn(d) && !finish.has(d.id)) continue;   // absorbed by its slack
        if (finish.has(d.id) && finish.get(d.id) >= moved) continue;  // already moved at least this far
        finish.set(d.id, moved);
        via.set(d.id, upId);
        next.push(d.id);
      }
    }
    frontier = next;
  }

  const byId = new Map(open.map((c) => [c.id, c]));
  const affected = [...finish.entries()].filter(([id]) => id !== root.id).map(([id, date]) => {
    const c = byId.get(id);
    const t = teamsOf(c);
    const before = lateBy(c, expectedOn(c));
    return { id, statement: c.statement, deliverableIssueKey: c.deliverableIssueKey, provider: t.provider.name,
      recipient: t.recipient.name, criticality: c.criticality ?? 'normal', committedDate: c.committedDate,
      newDate: date, lateBy: lateBy(c, date), wasLateBy: before, newlyLate: before === 0 && lateBy(c, date) > 0,
      via: byId.get(via.get(id))?.deliverableIssueKey ?? null };
  }).filter((a) => a.newDate > expectedOn(byId.get(a.id)))
    .sort((a, b) => b.lateBy - a.lateBy || a.committedDate.localeCompare(b.committedDate));

  // Jira releases (fix versions) of the root and every moved promise that would ship late.
  const releases = new Map();
  for (const [id, date] of finish) {
    for (const r of byId.get(id).releases ?? []) {
      if (!r.releaseDate || date <= r.releaseDate) continue;
      const prev = releases.get(r.name);
      const by = daysBetween(r.releaseDate, date);
      if (!prev || by > prev.lateBy) releases.set(r.name, { name: r.name, releaseDate: r.releaseDate, lateBy: by, via: byId.get(id).deliverableIssueKey });
    }
  }

  const rootT = teamsOf(root);
  return {
    root: { id: root.id, deliverableIssueKey: root.deliverableIssueKey, provider: rootT.provider.name, recipient: rootT.recipient.name,
      expected: expectedOn(root), newDate: finish.get(root.id), lateBy: lateBy(root, finish.get(root.id)) },
    days: n,
    affected,
    releases: [...releases.values()].sort((a, b) => b.lateBy - a.lateBy),
    highStakes: affected.filter((a) => a.lateBy > 0 && ['high', 'critical'].includes(a.criticality)).length,
  };
}
