import api, { route } from '@forge/api';
import { randomUUID } from 'node:crypto';
import { putCommitment } from '../adapters/store.js';
import { isProjectAdmin } from '../adapters/permissions.js';
import { reevaluate } from '../triggers/evaluate.js';
import { requestConfirmation } from '../triggers/notify.js';
import { CRITICALITY } from '../engine/urgency.js';
import { logEvent } from '../engine/history.js';

// Records a new promise, from the board's New commitment form, a suggestion (board or issue panel)
// or the issue panel's "Record this promise". Every new promise starts as "awaiting confirmation".
//   payload: { statement, deliverableIssueKey, dependentIssueKeys, committedDate, criticality, ownerId,
//              providerTeam, recipientTeam, confirmingTeam, fromSuggestion }
//   scope:   the project key the page is limited to, or null (global page)
// Issues are read as the user, so people can only create promises on issues they can see.

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;
const fail = (error) => ({ error });

export async function createCommitmentCore(payload = {}, accountId, scope = null) {
  const text = (v, max) => (typeof v === 'string' ? v.trim() : '').slice(0, max);
  const statement = text(payload.statement, 300);
  const deliverable = text(payload.deliverableIssueKey, 40).toUpperCase();
  const dependents = (Array.isArray(payload.dependentIssueKeys) ? payload.dependentIssueKeys
    : String(payload.dependentIssueKeys ?? '').split(/[\s,;]+/))
    .map((k) => String(k).trim().toUpperCase()).filter(Boolean);
  const criticality = payload.criticality ?? 'normal';
  const ownerId = typeof payload.ownerId === 'string' && payload.ownerId ? payload.ownerId : accountId;

  const problems = [];
  if (!statement) problems.push('Describe what is promised.');
  if (!ISSUE_KEY.test(deliverable)) problems.push('Give the deliverable as an issue key, for example C2D-12.');
  if (!ISO_DATE.test(payload.committedDate ?? '')) problems.push('Pick the committed date.');
  if (!CRITICALITY.includes(criticality)) problems.push(`Criticality must be one of ${CRITICALITY.join(', ')}.`);
  if (dependents.length > 10) problems.push('Name at most 10 waiting issues.');
  if (dependents.some((k) => !ISSUE_KEY.test(k))) problems.push('Waiting issues must be issue keys, separated by commas.');
  if (dependents.includes(deliverable)) problems.push('The deliverable cannot also be a waiting issue.');
  if (problems.length) return { error: problems.join(' ') };

  // Read every issue as the user: they can only create commitments on issues they can see.
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${deliverable}?fields=summary,project`);
  if (!res.ok) return fail(`${deliverable} was not found, or you cannot view it.`);
  const issue = await res.json();
  const projectKey = issue.fields.project.key;
  if (scope && projectKey !== scope) return fail(`${deliverable} is in project ${projectKey}. Create it from that project's page, or from Apps → Covenant team dependencies.`);
  for (const k of dependents) {
    const r = await api.asUser().requestJira(route`/rest/api/3/issue/${k}?fields=summary`);
    if (!r.ok) return fail(`${k} was not found, or you cannot view it.`);
  }

  const now = new Date().toISOString();
  const c = { id: `cmt-${randomUUID()}`, type: 'commitment', projectKey, statement,
    confirmingTeam: text(payload.confirmingTeam, 100) || null,
    sourceRef: { kind: 'issue', issueKey: deliverable }, confirmation: 'proposed',
    capturedBy: accountId, capturedAt: now, createdFrom: 'board',
    providerTeam: text(payload.providerTeam, 100) || null, recipientTeam: text(payload.recipientTeam, 100) || null,
    committedDate: payload.committedDate, deliverableIssueKey: deliverable, dependentIssueKeys: dependents,
    ownerId, criticality, risk: 'unknown', lifecycle: 'open', history: [] };
  logEvent(c, 'created', { by: accountId, via: payload.fromSuggestion ? 'suggested from a Jira link' : 'board' }, now);

  // Every new commitment starts as "awaiting confirmation", whoever creates it. It is tracked,
  // scored and escalated only once its owner (or a project admin) confirms it, with the Confirm
  // button on the board or the issue panel. Someone else named as owner is @mentioned and asked.
  await putCommitment(c);
  await reevaluate(c.id);
  const asked = ownerId !== accountId && (await requestConfirmation(c, accountId));
  const canConfirm = ownerId === accountId || (await isProjectAdmin(projectKey));
  return { ok: true, id: c.id, confirmed: false, asked, canConfirm, issueTitle: issue.fields.summary,
    message: `Commitment on ${deliverable} created and awaiting confirmation.`
      + (asked ? ' The owner was @mentioned on the issue and asked to confirm it.' : '')
      + (canConfirm ? ' You can confirm it now.' : ' The owner or a project admin confirms it from this page or the issue panel.') };
}
