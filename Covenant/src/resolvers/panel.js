import Resolver from '@forge/resolver';
import {
  recordsForIssue, getCommitment, putCommitment, activeDecisions, getDecision, putDecision,
  interventionsForCommitment, getIntervention, putIntervention,
} from '../adapters/store.js';
import { reevaluate } from '../triggers/evaluate.js';
import { redact, canConfirm } from '../adapters/permissions.js';
import { evaluateOptionCore, submitProposalCore } from '../actions/core.js';
import { approve } from '../execution/approve.js';
import { deliveryContext, cloudIdFrom } from '../adapters/teamworkGraph.js';
import { CRITICALITY } from '../engine/urgency.js';
import { teamsOf } from '../engine/teams.js';

// Backend for the "Covenant" issue panel (src/frontend/panel.jsx).
// Resolvers run as the app, so every mutating call checks the user's authority explicitly.

const resolver = new Resolver();
const STALE_MS = 60 * 60 * 1000;   // re-evaluate on view if the stored result is older than an hour
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

// Loads a commitment and makes sure it belongs to the issue the panel is open on, so a user
// cannot act on arbitrary commitment ids from another project.
async function commitmentOnIssue(id, context) {
  const c = await getCommitment(id);
  const issueKey = context.extension.issue.key;
  if (!c || (c.deliverableIssueKey !== issueKey && !(c.dependentIssueKeys ?? []).includes(issueKey))) return null;
  return c;
}

resolver.define('getPanel', async ({ context }) => {
  const issueKey = context.extension.issue.key;
  const refs = (await recordsForIssue(issueKey)).filter((r) => r.recordType === 'commitment');
  const commitments = [];
  for (const ref of refs) {
    let c = await getCommitment(ref.recordId);
    if (!c) continue;                                              // dangling reference
    if (!c.lastEvaluatedAt || Date.now() - Date.parse(c.lastEvaluatedAt) > STALE_MS) c = (await reevaluate(c.id)) ?? c;
    commitments.push({ ...c, interventions: await interventionsForCommitment(c.id) });
  }
  const decisions = await activeDecisions(context.extension.project.key);

  // Teamwork Graph context (owning team, linked code activity) for each visible deliverable,
  // fetched once per deliverable. Runs as the user, so it is permission-filtered for them.
  const visible = await redact(commitments);
  const cloudId = cloudIdFrom(context);
  const twg = {};
  for (const key of new Set(visible.filter((c) => !c.restricted).map((c) => c.deliverableIssueKey))) {
    twg[key] = await deliveryContext({ cloudId, issueKey: key,
      issueId: key === issueKey ? context.extension.issue.id : undefined });
  }
  const shown = [];
  for (const c of visible) {
    shown.push(c.restricted ? c : { ...c, teamworkGraph: twg[c.deliverableIssueKey], teams: teamsOf(c),
      canManage: await canConfirm(context.accountId, c) });   // may set criticality, contact and teams
  }
  return {
    issueKey, accountId: context.accountId,
    commitments: shown,
    decisions: await redact(decisions),
  };
});

// Confirms a proposed commitment or decision. Only confirmed records are authoritative.
resolver.define('confirmRecord', async ({ payload, context }) => {
  const isDecision = payload.type === 'decision';
  const record = isDecision ? await getDecision(payload.id) : await commitmentOnIssue(payload.id, context);
  if (!record) return { error: 'not_found' };
  if (isDecision && record.projectKey !== context.extension.project.key) return { error: 'not_found' };
  // owner, or a project administrator acting as delegate
  if (!(await canConfirm(context.accountId, record))) return { error: 'not_authorized' };
  Object.assign(record, { confirmation: 'confirmed', confirmedBy: context.accountId,
    confirmedAt: new Date().toISOString(), authority: record.ownerId === context.accountId ? 'owner' : 'delegate' });
  if (isDecision) {
    record.revision = (record.revision ?? 0) + 1;   // a change in revision invalidates outstanding approvals
    await putDecision(record);
    return { ok: true };
  }
  await putCommitment(record);
  return reevaluate(record.id);
});

resolver.define('setForecast', async ({ payload, context }) => {
  const c = await commitmentOnIssue(payload.id, context);
  if (!c) return { error: 'not_found' };
  if (c.ownerId !== context.accountId) return { error: 'owner_only' };
  if (!ISO_DATE.test(payload.date ?? '')) return { error: 'date must be YYYY-MM-DD' };
  Object.assign(c, { forecastDate: payload.date, forecastSource: 'owner', forecastUpdatedAt: new Date().toISOString() });
  await putCommitment(c);
  return reevaluate(c.id);
});

// Sets how critical a commitment is and who receives its escalations (default: the project lead).
// Same authority as confirming: the owner, or a project administrator acting as delegate.
resolver.define('setUrgencySettings', async ({ payload, context }) => {
  const c = await commitmentOnIssue(payload.id, context);
  if (!c) return { error: 'not_found' };
  if (!(await canConfirm(context.accountId, c))) return { error: 'not_authorized' };
  if (payload.criticality !== undefined) {
    if (!CRITICALITY.includes(payload.criticality)) return { error: `criticality must be one of ${CRITICALITY.join(', ')}` };
    c.criticality = payload.criticality;
  }
  if (payload.escalationContactId !== undefined) {
    if (payload.escalationContactId !== null && typeof payload.escalationContactId !== 'string') {
      return { error: 'escalationContactId must be an account id or null' };
    }
    c.escalationContactId = payload.escalationContactId;   // null = fall back to the project lead
  }
  await putCommitment(c);
  return reevaluate(c.id);   // urgency depends on criticality
});

// Sets the providing and/or receiving team by name. An empty string clears it, so the team falls
// back to Jira's Team field. Same authority as confirming.
resolver.define('setTeams', async ({ payload, context }) => {
  const c = await commitmentOnIssue(payload.id, context);
  if (!c) return { error: 'not_found' };
  if (!(await canConfirm(context.accountId, c))) return { error: 'not_authorized' };
  for (const field of ['providerTeam', 'recipientTeam']) {
    if (payload[field] === undefined) continue;
    if (typeof payload[field] !== 'string' || payload[field].length > 100) return { error: `${field} must be text up to 100 characters` };
    c[field] = payload[field].trim() || null;
  }
  await putCommitment(c);
  return reevaluate(c.id);
});

// Errors are returned rather than thrown so the panel can show them.
const safe = (fn) => async (req) => {
  try { return await fn(req); } catch (e) { return { error: String(e.message ?? e) }; }
};

resolver.define('evaluateOption', safe(async ({ payload, context }) => {
  if (!(await commitmentOnIssue(payload.commitmentId, context))) return { error: 'not_found' };
  return evaluateOptionCore(payload, context.accountId);
}));

resolver.define('submitProposal', safe(async ({ payload, context }) => {
  if (!(await commitmentOnIssue(payload.commitmentId, context))) return { error: 'not_found' };
  return submitProposalCore(payload, context.accountId);
}));

resolver.define('approve', safe(async ({ payload, context }) => {
  const iv = await getIntervention(payload.interventionId);
  if (!iv || !(await commitmentOnIssue(iv.commitmentId, context))) return { error: 'not_found' };
  return approve(payload.interventionId, context.accountId);   // approve() checks edit permission
}));

resolver.define('rejectProposal', safe(async ({ payload, context }) => {
  const iv = await getIntervention(payload.interventionId);
  const c = iv && (await commitmentOnIssue(iv.commitmentId, context));
  if (!c) return { error: 'not_found' };
  if (iv.status !== 'proposed') return { error: `intervention is ${iv.status}` };
  if (!(await canConfirm(context.accountId, c))) return { error: 'not_authorized' };
  await putIntervention({ ...iv, status: 'rejected', rejectedBy: context.accountId, rejectedAt: new Date().toISOString() });
  return { ok: true };
}));

export const handler = resolver.getDefinitions();
