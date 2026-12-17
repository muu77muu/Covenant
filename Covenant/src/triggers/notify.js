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
