import { addDays, daysBetween } from './dates.js';
import { downstream } from './dependencies.js';

// Helps a person pick a committed date they can defend, from the Jira deadlines of every task
// involved: the deliverable, the issues waiting on it, and what those block in turn (up to 3 hops).
// Pure (no Forge calls): the "New commitment" form runs it live as the person changes the date.
//
//   graph: { [issueKey]: { dueDate, remainingDays|null, blocks: [issueKey] } }  (engine graph)
//   waitingKeys: issues the person says wait on the deliverable; added to its Blocks links
//
// Returns:
//   planned      the deliverable's own Jira due date
//   earliest     today + its remaining estimate (when estimated): sooner is not realistic
//   latestSafe   the latest date that keeps every downstream task on time, and the task that sets it
//   suggested    the date to propose: the planned date if it is safe, otherwise the latest safe date
//   rows         one per downstream task: its due date, and how late it would be at committedDate
//   warnings     plain-language problems with the chosen date
export function planCommitment({ deliverableKey, waitingKeys = [], graph, today, committedDate }) {
  const root = graph[deliverableKey];
  if (!root) return null;
  const g = { ...graph, [deliverableKey]: { ...root, blocks: [...new Set([...(root.blocks ?? []), ...waitingKeys])] } };

  const planned = root.dueDate ?? null;
  const earliest = root.remainingDays != null ? addDays(today, root.remainingDays) : null;

  // Slack of each downstream task if the deliverable arrived today.
  const fromToday = downstream(deliverableKey, today, g);
  let latestSafe = null;
  let binding = null;
  for (const d of fromToday) {
    const due = g[d.issueKey]?.dueDate;
    if (!due) continue;
    const candidate = addDays(today, daysBetween(d.earliestFinish, due));   // today + slack
    if (!latestSafe || candidate < latestSafe) { latestSafe = candidate; binding = { issueKey: d.issueKey, dueDate: due }; }
  }

  let suggested = planned ?? earliest ?? latestSafe ?? null;
  if (latestSafe && suggested && suggested > latestSafe) suggested = latestSafe;
  if (earliest && suggested && suggested < earliest && (!latestSafe || earliest <= latestSafe)) suggested = earliest;
  if (suggested && suggested < today) suggested = today;

  const chosen = committedDate || suggested;
  const rows = chosen ? downstream(deliverableKey, chosen, g).map((d) => ({
    issueKey: d.issueKey, dueDate: g[d.issueKey]?.dueDate ?? null, remainingDays: g[d.issueKey]?.remainingDays ?? null,
    finishIfCommitted: d.earliestFinish, lateDays: d.days, known: d.kind === 'delay',
  })) : [];

  const warnings = [];
  if (earliest && latestSafe && earliest > latestSafe) {
    warnings.push(`Even starting now, ${deliverableKey} needs until ${earliest}, after the latest safe date ${latestSafe}: `
      + `${binding.issueKey} (due ${binding.dueDate}) will be late unless its date or scope changes.`);
  }
  if (chosen) {
    if (earliest && chosen < earliest) warnings.push(`${chosen} is before ${earliest}, the earliest finish from the remaining estimate.`);
    if (planned && chosen < planned) warnings.push(`${chosen} is before ${deliverableKey}'s own due date (${planned}); move the due date or pick a later date.`);
    const late = rows.filter((r) => r.lateDays > 0);
    if (late.length) warnings.push(`Committing to ${chosen} makes ${late.map((r) => `${r.issueKey} ${r.lateDays} day(s) late`).join(', ')}.`);
  }
  return { planned, earliest, latestSafe, binding, suggested, rows, warnings };
}
