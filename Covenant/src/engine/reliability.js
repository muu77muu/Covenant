import { teamsOf } from './teams.js';

// Track record: how often each team keeps its promises, and how much their dates move.
// Pure (no Forge calls), so it is unit-tested. Outcomes are stored when a promise closes
// (triggers/evaluate.js), in a ledger that survives archiving (adapters/store.js).
//
// A promise closes in one of four ways:
//   on_time       delivered by the date first promised
//   after_change  delivered by a date the other side agreed to move it to (renegotiated in time)
//   late          delivered after its committed date
//   missed        its date passed and it is still not delivered (it becomes late once delivered)
// "Kept" = on_time + after_change: the waiting team was never surprised.

const day = (iso) => (iso ? String(iso).slice(0, 10) : null);
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

// The date first promised, and how many times and days it was moved later by accepted changes.
export function dateMoves(c) {
  const moves = (c.history ?? []).filter((h) => h.type === 'change_accepted' && h.fromDate && h.toDate && h.toDate > h.fromDate);
  const firstDate = moves.length ? moves[0].fromDate : c.committedDate;
  return { firstDate, moves: moves.length, daysMoved: moves.reduce((n, h) => n + Math.max(0, daysBetween(h.fromDate, h.toDate)), 0) };
}

// The outcome entry for a promise that just closed; null while it is open, unconfirmed or on track.
//   status: 'delivered' | 'breached' (engine/teams.js statusOf)
export function outcomeOf(c, status, today) {
  if (c.confirmation !== 'confirmed' || !['delivered', 'breached'].includes(status)) return null;
  const t = teamsOf(c);
  const { firstDate, moves, daysMoved } = dateMoves(c);
  const closedOn = day(today);
  let result = 'missed';
  if (status === 'delivered') {
    if (!c.committedDate || closedOn <= firstDate) result = 'on_time';
    else if (closedOn <= c.committedDate) result = 'after_change';
    else result = 'late';
  }
  return { id: c.id, issueKey: c.deliverableIssueKey, provider: t.provider.name, recipient: t.recipient.name,
    firstDate, finalDate: c.committedDate, closedOn, result, moves, daysMoved,
    lateBy: result === 'late' || result === 'missed' ? Math.max(0, daysBetween(c.committedDate, closedOn)) : 0,
    ...(c.demo ? { demo: true } : {}) };
}

const blank = (team) => ({ team, closed: 0, onTime: 0, afterChange: 0, late: 0, missed: 0, moves: 0, daysMoved: 0, lateDays: 0 });
const rate = (n, d) => (d ? Math.round((100 * n) / d) : null);
const finish = (r) => ({ ...r,
  keptRate: rate(r.onTime + r.afterChange, r.closed),        // the waiting team was never surprised
  firstDateRate: rate(r.onTime, r.closed),                    // kept the date first promised
  avgDaysMoved: r.closed ? Math.round((10 * r.daysMoved) / r.closed) / 10 : 0,
  avgLateBy: r.late + r.missed ? Math.round((10 * r.lateDays) / (r.late + r.missed)) / 10 : 0 });

function add(r, o) {
  r.closed += 1;
  r[{ on_time: 'onTime', after_change: 'afterChange', late: 'late', missed: 'missed' }[o.result]] += 1;
  r.moves += o.moves ?? 0;
  r.daysMoved += o.daysMoved ?? 0;
  r.lateDays += o.lateBy ?? 0;
}

// Per promising team, plus a total row and a month-by-month trend (by the month each closed).
//   outcomes: ledger entries; open: open commitments (for "now at risk" next to the history)
export function trackRecord(outcomes, open = []) {
  const byTeam = new Map();
  const total = blank('All teams');
  const byMonth = new Map();
  for (const o of outcomes) {
    if (!byTeam.has(o.provider)) byTeam.set(o.provider, blank(o.provider));
    add(byTeam.get(o.provider), o);
    add(total, o);
    const m = String(o.closedOn).slice(0, 7);
    if (!byMonth.has(m)) byMonth.set(m, blank(m));
    add(byMonth.get(m), o);
  }
  const openBy = new Map();
  for (const c of open) {
    const name = teamsOf(c).provider.name;
    const x = openBy.get(name) ?? { open: 0, troubled: 0 };
    x.open += 1;
    if (['at_risk', 'breached'].includes(c.status)) x.troubled += 1;
    openBy.set(name, x);
  }
  const teams = [...byTeam.values()].map(finish).map((r) => ({ ...r, ...(openBy.get(r.team) ?? { open: 0, troubled: 0 }) }))
    // least reliable first: those are the conversations to have
    .sort((a, b) => (a.keptRate ?? 101) - (b.keptRate ?? 101) || b.closed - a.closed);
  const months = [...byMonth.values()].map(finish).sort((a, b) => a.team.localeCompare(b.team)).slice(-6);
  return { teams, total: finish(total), months };
}
