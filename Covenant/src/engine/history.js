// Commitment history: an append-only log of what happened to a promise and who did it.
// Pure functions (no Forge calls), so they run in resolvers, triggers and tests alike.
//
// Every entry is { type, at, by?, ...details }. Types written by Covenant:
//   created          - the promise was recorded (board form, agent capture or demo)
//   confirmed        - the owner or a project admin confirmed it
//   status           - its health changed, e.g. on_track -> at_risk (from, to, reasons)
//   forecast         - the owner set a forecast date (date)
//   confidence       - the owner said how confident they are (level, note)
//   change_proposed  - someone asked to change the date or wording (change)
//   change_accepted  - the other side accepted it (change, fromDate, toDate)
//   change_rejected  - the other side rejected it (change, note)
//   intervention     - an approved recovery was carried out (written by src/execution/stages.js)
//   archived         - a project admin archived it (reason); restored - brought back

export const HISTORY_LIMIT = 60;   // oldest entries are dropped beyond this, to keep each record small

// Appends one entry and returns the commitment (mutated in place, like the rest of the engine).
export function logEvent(c, type, details = {}, at = new Date().toISOString()) {
  const entry = { type, at, ...details };
  c.history = [...(c.history ?? []), entry].slice(-HISTORY_LIMIT);
  return c;
}

// How many times the committed date was moved later by an accepted change: "slipped 2×".
// A promise that keeps moving is a signal on its own, even when it is on track today.
export function slipCount(c) {
  return (c.history ?? []).filter((h) => h.type === 'change_accepted' && h.toDate && h.fromDate && h.toDate > h.fromDate).length;
}

// The newest entries first, for the panel and the board's details view.
export const recentHistory = (c, n = 10) => [...(c.history ?? [])].reverse().slice(0, n);

// One plain-language line per entry type. `name` turns an account id into something readable
// (the UI shows a <User> next to the line instead, so it passes nothing).
export function describeEvent(h, name = () => null) {
  const who = h.by ? name(h.by) : null;
  const suffix = who ? ` by ${who}` : '';
  switch (h.type) {
    case 'created': return `Recorded${suffix}${h.via ? ` (${h.via})` : ''}`;
    case 'confirmed': return `Confirmed${suffix}${h.authority === 'delegate' ? ' as project admin' : ''}`;
    case 'status': return `Status changed from ${label(h.from)} to ${label(h.to)}`;
    case 'forecast': return `Forecast set to ${h.date}${suffix}`;
    case 'confidence': return `Confidence set to ${h.level}${suffix}${h.note ? `: ${h.note}` : ''}`;
    case 'change_proposed': return `Change proposed${suffix}: ${describeChange(h.change)}`;
    case 'change_accepted': return `Change accepted${suffix}: ${describeChange(h.change)}`;
    case 'change_rejected': return `Change rejected${suffix}${h.note ? `: ${h.note}` : ''}`;
    case 'nudge': return `Owner asked for an update${suffix}`;
    case 'archived': return `Archived${suffix}${h.reason ? `: ${h.reason}` : ''}`;
    case 'restored': return `Restored${suffix}`;
    case 'intervention': return `Recovery carried out: ${h.change ?? ''}${h.taskKey ? ` (${h.taskKey})` : ''}`;
    default: return String(h.type);
  }
}

const LABELS = { on_track: 'on track', at_risk: 'at risk', breached: 'breached', delivered: 'delivered', proposed: 'awaiting confirmation' };
const label = (s) => LABELS[s] ?? String(s);

// "date 2026-01-07 → 2026-01-09; wording changed; reason: …"
export function describeChange(ch) {
  if (!ch) return '';
  const parts = [];
  if (ch.newDate) parts.push(`date ${ch.oldDate ?? '?'} → ${ch.newDate}`);
  if (ch.newStatement) parts.push('wording changed');
  if (ch.reason) parts.push(`reason: ${ch.reason}`);
  return parts.join('; ');
}
