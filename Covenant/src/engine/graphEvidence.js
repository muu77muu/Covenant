import { daysBetween } from './dates.js';

// Teamwork Graph evidence, as the risk engine and the board use it.
//
// Teamwork Graph can only be read AS A USER (src/adapters/teamworkGraph.js), so background jobs
// cannot ask it anything. Instead, every time a person's request reads the graph for a promise
// (issue panel, board "Check delivery evidence", the Rovo agent), the result is saved on the
// commitment as a small snapshot:
//
//   c.graphEvidence = { at, owningTeams: [{ id, name }], activity: { branches, commits, builds, total } | null }
//
// The daily job and Jira events then reuse that snapshot. It only produces SIGNALS (softer
// warnings that raise urgency), never at-risk on its own: the graph shows what a user is allowed to
// see, so "no linked code" may simply mean the code lives somewhere this user cannot see.
//
// Everything here is pure (no Forge calls) so it can be unit tested.

export const EVIDENCE_FRESH_DAYS = 3;     // a snapshot older than this is not used for signals
export const NO_CODE_WINDOW_DAYS = 7;     // "no linked code" only matters when the date is this close
export const SNAPSHOT_REFRESH_HOURS = 12; // the panel re-saves a snapshot at most this often

const norm = (s) => String(s ?? '').trim().toLowerCase();

// The snapshot saved on a commitment from one deliveryContext() result. Returns null when the
// graph is not configured or returned nothing useful (so an old snapshot is not overwritten by noise).
export function snapshotFrom(ctx, at = new Date().toISOString()) {
  if (!ctx || !ctx.configured) return null;
  const owningTeams = (ctx.owningTeams ?? []).map((t) => ({ id: t.id, name: t.name ?? null }));
  const activity = ctx.activity ? { branches: ctx.activity.branches, commits: ctx.activity.commits,
    builds: ctx.activity.builds, total: ctx.activity.total } : null;
  if (!owningTeams.length && !activity) return null;
  return { at, owningTeams, activity };
}

// True when the new snapshot says something different from the stored one, or the stored one is
// old enough to refresh. Keeps the issue panel from writing storage on every view.
export function snapshotChanged(prev, next, now = new Date().toISOString()) {
  if (!next) return false;
  if (!prev) return true;
  const strip = (s) => JSON.stringify({ t: (s.owningTeams ?? []).map((t) => t.id).sort(), a: s.activity });
  if (strip(prev) !== strip(next)) return true;
  return (Date.parse(now) - Date.parse(prev.at)) / 3600000 >= SNAPSHOT_REFRESH_HOURS;
}

// The team Teamwork Graph says owns the deliverable (first one), or null.
export const graphTeamOf = (c) => c?.graphEvidence?.owningTeams?.find((t) => t.name)?.name ?? null;

// Signals from the stored snapshot:
//   no_code_activity:<daysLeft>  the date is within a week, the work is not done, and no branch,
//                                commit or build is linked to the deliverable
//   team_mismatch:<team>         the graph names an owning team that is not the team making the promise
export function graphSignals(c, today, providerName = null) {
  const ev = c?.graphEvidence;
  if (!ev?.at || daysBetween(ev.at, today) > EVIDENCE_FRESH_DAYS) return [];
  if (c.confirmation !== 'confirmed' || c.lifecycle === 'fulfilled') return [];
  const out = [];
  const daysLeft = c.committedDate ? daysBetween(today, c.committedDate) : null;
  if (ev.activity && ev.activity.total === 0 && daysLeft !== null && daysLeft >= 0 && daysLeft <= NO_CODE_WINDOW_DAYS) {
    out.push(`no_code_activity:${daysLeft}`);
  }
  const names = (ev.owningTeams ?? []).map((t) => t.name).filter(Boolean);
  if (providerName && names.length && !names.some((n) => norm(n) === norm(providerName))) {
    out.push(`team_mismatch:${names[0]}`);
  }
  return out;
}

// Plain words for the codes above (risk.js describeReason delegates here).
export function describeGraphSignal(code) {
  const [kind, n] = String(code).split(':');
  if (kind === 'no_code_activity') {
    const when = n === '0' ? 'today' : n === '1' ? 'tomorrow' : `in ${n} days`;
    return `due ${when} and no branch, commit or build is linked to it in Teamwork Graph`;
  }
  if (kind === 'team_mismatch') return `Teamwork Graph says ${String(code).slice(kind.length + 1)} owns the work`;
  return null;
}
