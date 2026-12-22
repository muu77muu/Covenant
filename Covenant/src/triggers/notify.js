import api, { route } from '@forge/api';
import { describeReasons } from '../engine/risk.js';

// Notifications are Jira comments on the deliverable issue. A comment that @mentions someone
// makes Jira send them its normal notification (email / in-app), so no extra channel or scope is needed.

const text = (t) => ({ type: 'text', text: t });
const mention = (accountId) => ({ type: 'mention', attrs: { id: accountId } });
const doc = (...content) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content }] });

async function postComment(issueKey, body) {
  const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body }) });
  if (!res.ok) console.error(`Covenant: comment on ${issueKey} failed (${res.status})`);
  return res.ok;
}

export async function notifyStateChange(c) {
  if (c.lastNotified === `${c.risk}:${c.riskReasons.join(',')}`) return;  // dedupe
  const ok = await postComment(c.deliverableIssueKey, doc(
    text(`Covenant: commitment to ${c.recipientTeam ?? 'another team'} is at risk: ${describeReasons(c.riskReasons).join('; ')}. `),
    text('Open the Covenant panel on this issue to investigate.')));
  if (ok) c.lastNotified = `${c.risk}:${c.riskReasons.join(',')}`;          // otherwise retry next run
}

// The escalation contact: the person set on the commitment, otherwise the project lead.
export async function escalationContact(c) {
  if (c.escalationContactId) return c.escalationContactId;
  const res = await api.asApp().requestJira(route`/rest/api/3/project/${c.projectKey}`);
  return res.ok ? (await res.json()).lead?.accountId ?? null : null;
}

// Sends one escalation (see engine/urgency.js escalationsDue). Returns true when it was posted.
export async function sendEscalation(c, e) {
  const to = e.to === 'owner' ? c.ownerId : await escalationContact(c);
  const who = to ? [mention(to), text(' ')] : [];
  const urgency = c.urgency ? ` Urgency: ${c.urgency.level} (${c.urgency.score}/100).` : '';
  const recipient = c.recipientTeam ?? 'another team';
  const messages = {
    owner_reminder: `Covenant reminder: your commitment to ${recipient} is due on ${c.committedDate}. `
      + 'Please confirm it is still on track, or update your forecast in the Covenant panel.',
    still_at_risk: `Covenant escalation: the commitment to ${recipient} (due ${c.committedDate}) is still at risk `
      + `and no recovery has been approved (${describeReasons(c.riskReasons).join('; ')}). Please review it in the Covenant panel.`,
    critical_breach: `Covenant escalation: a ${c.criticality} commitment to ${recipient} was due on ${c.committedDate} `
      + `and has not been delivered. ${recipient} should be told, and a new date agreed.`,
    stale_nudge: `Covenant check-in: nothing has changed on this issue since ${c.issueUpdatedOn}, and your commitment to ${recipient} `
      + `is due on ${c.committedDate}. If it is on track, say so by setting your confidence in the Covenant panel; `
      + 'if not, update your forecast or propose a new date.',
  };
  return postComment(c.deliverableIssueKey, doc(...who, text(messages[e.kind] + urgency)));
}

// Asks the chosen owner to confirm a commitment someone else recorded for them (New commitment form).
export async function requestConfirmation(c, requestedById) {
  const by = requestedById ? [mention(requestedById), text(' recorded a commitment for ')] : [text('A commitment was recorded for ')];
  return postComment(c.deliverableIssueKey, doc(
    ...by, mention(c.ownerId),
    text(`: "${c.statement}" (${c.providerTeam ?? 'your team'} → ${c.recipientTeam ?? 'another team'}, by ${c.committedDate}). `
      + 'Please confirm or correct it in the Covenant panel on this issue. Until then it is shown as awaiting confirmation and is not scored.')));
}

// Asks the other side of a promise to accept or reject a proposed change (see engine/changes.js).
// The person asked is the requester when the owner proposed it, and the owner otherwise; with
// nobody else to ask (the owner recorded it themselves) the comment still tells a project admin.
export async function requestChangeDecision(c, change) {
  const askId = change.proposedBy === c.ownerId ? c.capturedBy : c.ownerId;
  const ask = askId && askId !== change.proposedBy ? [mention(askId), text(' ')] : [];
  const what = [change.newDate ? `move the date from ${change.oldDate} to ${change.newDate}` : null,
    change.newStatement ? `change the wording to "${change.newStatement}"` : null].filter(Boolean).join(' and ');
  return postComment(c.deliverableIssueKey, doc(...ask, mention(change.proposedBy),
    text(` proposes to ${what} for the commitment "${c.statement}" (${c.providerTeam ?? 'providing team'} → `
      + `${c.recipientTeam ?? 'waiting team'}). Reason: ${change.reason}. `
      + (ask.length ? 'Please accept or reject it in the Covenant panel on this issue.'
        : 'A project admin can accept or reject it in the Covenant panel on this issue.'))));
}

// Tells the proposer what happened to their change.
export async function notifyChangeDecided(c, change, accepted, deciderId) {
  return postComment(c.deliverableIssueKey, doc(mention(change.proposedBy),
    text(accepted
      ? ` your change to the commitment "${c.statement}" was accepted by `
      : ` your change to the commitment "${c.statement}" was rejected by `),
    mention(deciderId),
    text(accepted ? `. It is now due on ${c.committedDate}.` : '. The promise keeps its current date and wording.')));
}

// Someone asks the owner for an update (Rovo agent nudge-owner). The optional message is the
// asker's own words, quoted after the standard request.
export async function nudgeOwner(c, askedById, message) {
  return postComment(c.deliverableIssueKey, doc(mention(c.ownerId), text(' '), mention(askedById),
    text(` asks for an update on your commitment "${c.statement}" to ${c.recipientTeam ?? 'another team'}, due ${c.committedDate}. `
      + 'Is it still on track? Set your confidence, update your forecast or propose a new date in the Covenant panel on this issue.'
      + (message ? ` Their note: "${message}"` : ''))));
}

// One comment for a whole change set (src/actions/changeSet.js), on the root promise's deliverable:
// it @mentions everyone on either side of every promise that moved, once, and lists each change.
// A comment that mentions several people sends each of them a single Jira notification, instead of
// one comment (and one email) per promise.
//   result: { root, applied: [...], proposed: [...], skipped: [...], tasks: [...], releases: [...] }
export async function postChangeSetSummary(rootIssueKey, result, deciderId, notifyIds) {
  const para = (...content) => ({ type: 'paragraph', content });
  const item = (t) => ({ type: 'listItem', content: [para(text(t))] });
  const list = (items) => ({ type: 'bulletList', content: items.map(item) });
  const r = result.root;
  const blocks = [
    para(mention(deciderId), text(` accepted moving "${r.statement}" from ${r.oldDate} to ${r.newDate}`
      + (r.reason ? ` (${r.reason})` : '') + '. Knock-on changes, reviewed and confirmed together:')),
  ];
  if (result.applied.length) {
    blocks.push(para(text('Moved now:')),
      list(result.applied.map((p) => `${p.deliverableIssueKey}: ${p.provider} → ${p.recipient}, ${p.oldDate} → ${p.newDate}`)));
  }
  if (result.proposed.length) {
    blocks.push(para(text('Proposed, waiting for the other side to accept in the Covenant panel:')),
      list(result.proposed.map((p) => `${p.deliverableIssueKey}: ${p.provider} → ${p.recipient}, ${p.oldDate} → ${p.newDate}`)));
  }
  if (result.tasks.length) {
    blocks.push(para(text('Jira due dates moved:')), list(result.tasks.map((t) => `${t.key}: ${t.oldDue} → ${t.newDue}`)));
  }
  if (result.skipped.length) {
    blocks.push(para(text('Not changed (already has a change waiting for an answer): '
      + result.skipped.map((p) => p.deliverableIssueKey).join(', '))));
  }
  if (result.releases.length) {
    blocks.push(para(text(`Releases that now ship late: ${result.releases.map((x) => `${x.name} (due ${x.releaseDate}, ${x.lateBy} d late)`).join(', ')}.`)));
  }
  const who = notifyIds.filter((id) => id && id !== deciderId);
  if (who.length) blocks.push(para(text('For: '), ...who.flatMap((id, i) => [...(i ? [text(', ')] : []), mention(id)])));
  return postComment(rootIssueKey, { type: 'doc', version: 1, content: blocks });
}

// A new Jira Blocks link between two teams that no promise covers (triggers/linkPrompt.js): asks the
// blocking task's assignee, on that task, to record the promise, and tells the waiting task's
// assignee. The issue panel on this task already has the promise filled in, one click to record.
//   s: a suggestion (engine/suggest.js)
export async function promptForPromise(s, waitingAssigneeId) {
  const owner = s.ownerId ? [mention(s.ownerId), text(' ')] : [];
  const waiting = waitingAssigneeId && waitingAssigneeId !== s.ownerId ? [text(' '), mention(waitingAssigneeId), text(' is waiting on it.')] : [];
  return postComment(s.deliverable, doc(...owner,
    text(`Covenant: ${s.deliverable} now blocks ${s.waiting} (${s.why}), and no promise covers it yet. `
      + `Open the Covenant panel on this issue: the promise is filled in (${s.providerTeam ?? 'your team'} → ${s.recipientTeam ?? 'the waiting team'}`
      + `${s.suggestedDate ? `, by ${s.suggestedDate}` : ''}). Check it and record it, or mark it as not a promise.`), ...waiting));
}
