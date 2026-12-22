import Resolver from '@forge/resolver';
import {
  recordsForIssue, getCommitment, putCommitment, activeDecisions, getDecision, putDecision,
  interventionsForCommitment, getIntervention, putIntervention,
} from '../adapters/store.js';
import { reevaluate } from '../triggers/evaluate.js';
import { redact, canConfirm, isProjectAdmin } from '../adapters/permissions.js';
import { proposeChangeCore, decideChangeCore, setConfidenceCore } from '../actions/changes.js';
import { mayPropose, mayDecide } from '../engine/changes.js';
import { logEvent, slipCount } from '../engine/history.js';
import { evaluateOptionCore, submitProposalCore } from '../actions/core.js';
import { approve } from '../execution/approve.js';
import { deliveryContext, cloudIdFrom } from '../adapters/teamworkGraph.js';
import { CRITICALITY } from '../engine/urgency.js';
import { teamsOf } from '../engine/teams.js';
import { saveEvidence } from '../actions/evidence.js';
import { previewChangeSetCore, applyChangeSetCore } from '../actions/changeSet.js';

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
  // Keep what the graph said on each promise (at most every 12 hours), so the risk engine, the
  // daily job and the team map can use it without a user. See engine/graphEvidence.js.
  for (const c of visible.filter((v) => !v.restricted)) {
    try { await saveEvidence(c, twg[c.deliverableIssueKey]); }
    catch (e) { console.error(`Covenant: saving graph evidence for ${c.id} failed`, e); }
  }
  const shown = [];
  const admin = await isProjectAdmin(context.extension.project.key);
  for (const c of visible) {
    shown.push(c.restricted ? c : { ...c, teamworkGraph: twg[c.deliverableIssueKey], teams: teamsOf(c),
      canManage: c.ownerId === context.accountId || admin,     // may set criticality, contact and teams
      canPropose: c.lifecycle !== 'fulfilled' && !c.pendingChange && mayPropose(c, context.accountId, admin),
      canDecide: mayDecide(c, context.accountId, admin), slips: slipCount(c) });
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
  if (!isDecision) logEvent(record, 'confirmed', { by: context.accountId, authority: record.authority }, record.confirmedAt);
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
  logEvent(c, 'forecast', { by: context.accountId, date: payload.date }, c.forecastUpdatedAt);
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

// Renegotiation and confidence: the same rules as on the board (src/actions/changes.js).
resolver.define('proposeChange', safe(async ({ payload = {}, context }) => {
  const c = await commitmentOnIssue(payload.id, context);
  return c ? proposeChangeCore(c, payload, context.accountId) : { error: 'not_found' };
}));

resolver.define('decideChange', safe(async ({ payload = {}, context }) => {
  const c = await commitmentOnIssue(payload.id, context);
  return c ? decideChangeCore(c, payload, context.accountId) : { error: 'not_found' };
}));

// Knock-on changes of the change waiting on a promise, and accepting it with them in one go
// (src/actions/changeSet.js). The panel reviews the same plan as the board.
resolver.define('previewChange', safe(async ({ payload = {}, context }) => {
  const c = await commitmentOnIssue(payload.id, context);
  return c ? previewChangeSetCore(c, payload, context.accountId) : { error: 'not_found' };
}));

resolver.define('applyChangeSet', safe(async ({ payload = {}, context }) => {
  const c = await commitmentOnIssue(payload.id, context);
  return c ? applyChangeSetCore(c, payload, context.accountId) : { error: 'not_found' };
}));

resolver.define('setConfidence', safe(async ({ payload = {}, context }) => {
  const c = await commitmentOnIssue(payload.id, context);
  return c ? setConfidenceCore(c, payload, context.accountId) : { error: 'not_found' };
}));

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
