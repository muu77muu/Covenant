import { statusOf, teamsOf } from './teams.js';
import { mayDecide } from './changes.js';

// Weekly digest: for each person, one message with what they owe, what is owed to them and what
// waits for their answer, instead of one comment per event. Pure (no Forge calls), so it is
// unit-tested; triggers/digest.js sends it through Jira's own notification email.
//
// A person gets a digest only when something is worth reading: a promise of theirs or to them is
// at risk or breached, is due within the window, or waits for their confirmation or answer.

const WINDOW_DAYS = 14;
const MAX_LINES = 8;            // per section; the rest are counted
const addDays = (iso, n) => new Date(Date.parse(iso) + n * 86400000).toISOString().slice(0, 10);

const line = (c) => {
  const t = teamsOf(c);
  const s = statusOf(c);
  const tag = { at_risk: 'AT RISK', breached: 'BREACHED' }[s] ?? (s === 'proposed' ? 'awaiting confirmation' : 'on track');
  return { key: c.deliverableIssueKey, text: `${c.deliverableIssueKey}: ${t.provider.name} → ${t.recipient.name}, due ${c.committedDate} (${tag})${
    c.urgency?.level && ['high', 'critical'].includes(c.urgency.level) ? `, ${c.urgency.level} urgency` : ''}`, rank: rankOf(c) };
};
const rankOf = (c) => ({ breached: 0, at_risk: 1 }[statusOf(c)] ?? 2) * 1000 - (c.urgency?.score ?? 0);
const worth = (c, today) => ['at_risk', 'breached'].includes(statusOf(c)) || (c.committedDate && c.committedDate <= addDays(today, WINDOW_DAYS));

// commitments: the active promises in scope. "Waiting for your answer" uses the sides of each
// promise only (not admin rights), so admins are not sent every change in the project.
// Returns [{ accountId, issueKey (where to send it), sections: [{ title, lines, more }], counts }]
export function buildDigests(commitments, today) {
  const open = commitments.filter((c) => c.lifecycle !== 'fulfilled' && !c.archived);
  const people = new Set(open.flatMap((c) => [c.ownerId, c.capturedBy]).filter(Boolean));
  const out = [];
  for (const me of people) {
    const owes = open.filter((c) => c.ownerId === me && c.confirmation === 'confirmed' && worth(c, today));
    const owed = open.filter((c) => c.capturedBy === me && c.ownerId !== me && c.confirmation === 'confirmed' && worth(c, today));
    const answer = [
      ...open.filter((c) => c.confirmation !== 'confirmed' && c.ownerId === me),
      ...open.filter((c) => c.pendingChange && mayDecide(c, me, false)),
    ];
    const sections = [
      ['Waiting for your answer (confirm a promise, or accept or reject a change)', answer],
      ['What you owe (at risk, breached or due within two weeks)', owes],
      ['What is owed to you (at risk, breached or due within two weeks)', owed],
    ].filter(([, list]) => list.length).map(([title, list]) => {
      const lines = [...new Map(list.map((c) => [c.id, line(c)])).values()].sort((a, b) => a.rank - b.rank);
      return { title, lines: lines.slice(0, MAX_LINES).map((l) => l.text), more: Math.max(0, lines.length - MAX_LINES), keys: lines.map((l) => l.key) };
    });
    if (!sections.length) continue;
    // Jira sends the email "about" one issue: the most pressing one this person is involved in.
    const issueKey = sections.flatMap((s) => s.keys)[0];
    const troubled = [...owes, ...owed].filter((c) => ['at_risk', 'breached'].includes(statusOf(c))).length;
    out.push({ accountId: me, issueKey, sections: sections.map(({ keys, ...s }) => s),
      counts: { answer: answer.length, owes: owes.length, owed: owed.length, troubled } });
  }
  return out;
}

// The email: a subject and a plain-text body (Jira wraps it in its own notification template).
export function digestText(d, boardHint = 'Open Covenant cross-team commitments in the project sidebar for details.') {
  const c = d.counts;
  const subject = `Covenant weekly: ${[c.answer && `${c.answer} waiting for your answer`, c.troubled && `${c.troubled} at risk or breached`,
    `${c.owes} you owe, ${c.owed} owed to you`].filter(Boolean).join(', ')}`;
  const body = [...d.sections.flatMap((s) => [s.title, ...s.lines.map((l) => `  - ${l}`), ...(s.more ? [`  … and ${s.more} more`] : []), '']), boardHint].join('\n');
  return { subject, body };
}
