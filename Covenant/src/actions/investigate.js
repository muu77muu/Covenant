import api, { route } from '@forge/api';
import { randomUUID } from 'node:crypto';
import { recordsForIssue, getCommitment, activeDecisions, putCommitment, putDecision } from '../adapters/store.js';
import { redact } from '../adapters/permissions.js';
import { reevaluate } from '../triggers/evaluate.js';
import { deliveryContext } from '../adapters/teamworkGraph.js';
import { CRITICALITY } from '../engine/urgency.js';
import { teamsOf } from '../engine/teams.js';
import { describeReasons } from '../engine/risk.js';
import { logEvent, slipCount } from '../engine/history.js';
import { proposeChangeCore } from './changes.js';
import { saveEvidence } from './evidence.js';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const RULE_EFFECTS = ['PROHIBIT', 'REQUIRE', 'ALLOW_IF'];

// Reads an issue AS THE USER. Agents act for a person, so they may only see what that person sees.
async function userIssue(issueKey) {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary,project`);
  if (!res.ok) throw new Error(`issue ${issueKey} not found or not visible to you`);
  return res.json();
}

// investigate-risk: risk state, reasons, affected work and governing decisions for an issue,
// plus Teamwork Graph context (owning team, linked code activity) for each deliverable.
export async function investigateCore(issueKey, accountId, cloudId) {
  if (!issueKey) throw new Error('issueKey is required');
  const issue = await userIssue(issueKey);
  const projectKey = issue.fields.project.key;

  const refs = (await recordsForIssue(issueKey)).filter((r) => r.recordType === 'commitment');
  const commitments = [];
  for (const ref of refs) {
    const c = (await reevaluate(ref.recordId)) ?? (await getCommitment(ref.recordId));  // fresh risk
    if (c) commitments.push(c);
  }
  const decisions = await activeDecisions(projectKey);
  const visible = await redact(commitments);

  // Teamwork Graph context for each deliverable the user may see (at most 5, to bound the calls).
  // Runs as the user, so it only returns graph data that person is allowed to see.
  const deliverables = [...new Set(visible.filter((c) => !c.restricted).map((c) => c.deliverableIssueKey))];
  if (!deliverables.length) deliverables.push(issueKey);
  const teamworkGraph = await Promise.all(deliverables.slice(0, 5).map((key) =>
    deliveryContext({ cloudId, issueKey: key, issueId: key === issueKey ? issue.id : undefined })));
  // Remember the evidence on each promise, so later risk checks can use it (engine/graphEvidence.js).
  const byKey = Object.fromEntries(teamworkGraph.map((t) => [t.issueKey, t]));
  for (const c of visible.filter((v) => !v.restricted && byKey[v.deliverableIssueKey])) {
    try { await saveEvidence(c, byKey[c.deliverableIssueKey]); } catch (e) { console.error('Covenant: saving graph evidence failed', e); }
  }

  const view = (c) => (c.restricted ? c : {
    commitmentId: c.id, statement: c.statement, recipientTeam: c.recipientTeam,
    deliverableIssueKey: c.deliverableIssueKey, committedDate: c.committedDate,
    confirmation: c.confirmation, lifecycle: c.lifecycle, risk: c.risk, reasons: c.riskReasons ?? [],
    reasonsExplained: describeReasons(c.riskReasons ?? []),
    forecast: c.forecast ?? null, affectedWork: c.impact ?? [], renegotiationPending: Boolean(c.renegotiationPending),
    pendingChange: c.pendingChange ?? null, timesDateMoved: slipCount(c),
    ownerConfidence: c.confidence ? { level: c.confidence, note: c.confidenceNote, setOn: c.confidenceUpdatedAt } : null,
    signals: describeReasons(c.signals ?? []),
    criticality: c.criticality ?? 'normal', urgency: c.urgency ?? null,
    providerTeam: teamsOf(c).provider, recipientTeamResolved: teamsOf(c).recipient,
    dependsOn: c.upstream ?? [],
    escalationsSent: Object.keys(c.escalations ?? {}),
  });
  return {
    issueKey,
    commitments: visible.map(view),
    governingDecisions: (await redact(decisions)).map((d) => (d.restricted ? d : {
      decisionId: d.id, revision: d.revision, statement: d.statement, confirmation: d.confirmation, rules: d.rules })),
    teamworkGraph,
    note: commitments.length ? undefined : 'No commitments are tracked on this issue yet.',
  };
}

function parseProposal(json) {
  if (!json) return {};
  try { return typeof json === 'string' ? JSON.parse(json) : json; }
  catch { throw new Error('proposalJson is not valid JSON'); }
}

function validateRules(rules) {
  if (!Array.isArray(rules) || rules.length === 0) throw new Error('a decision needs a non-empty rules[] array');
  return rules.map((r, i) => {
    if (!RULE_EFFECTS.includes(r.effect)) throw new Error(`rule ${i}: effect must be one of ${RULE_EFFECTS.join(', ')}`);
    if (!r.actionType) throw new Error(`rule ${i}: actionType is required`);
    return { ruleId: r.ruleId ?? `r${i + 1}`, effect: r.effect, actionType: r.actionType,
      scope: r.scope ?? {}, condition: r.condition ?? null };
  });
}

// capture-agreement: stores a PROPOSED commitment or decision. Nothing here is authoritative:
// the rules engine and risk model ignore it until a person confirms it in the Covenant panel.
export async function captureCore(p, accountId) {
  if (!p.issueKey) throw new Error('issueKey is required');
  const issue = await userIssue(p.issueKey);
  const projectKey = issue.fields.project.key;

  // Read the source comment as the user: proves they can see it, and gives us its author.
  let author = accountId;
  let sourceRef = { kind: 'issue', issueKey: p.issueKey };
  if (p.commentId) {
    const res = await api.asUser().requestJira(route`/rest/api/3/issue/${p.issueKey}/comment/${p.commentId}`);
    if (!res.ok) throw new Error(`comment ${p.commentId} not found or not visible to you`);
    author = (await res.json()).author?.accountId ?? accountId;
    sourceRef = { kind: 'comment', issueKey: p.issueKey, id: String(p.commentId) };
  }

  const proposal = parseProposal(p.proposalJson);
  const base = { projectKey, sourceRef, confirmation: 'proposed', capturedBy: accountId,
    capturedAt: new Date().toISOString() };

  switch (p.classification) {
    case 'commitment': {
      if (!proposal.statement) throw new Error('a commitment needs a statement');
      if (!ISO_DATE.test(proposal.committedDate ?? '')) throw new Error('a commitment needs committedDate as YYYY-MM-DD');
      if (proposal.criticality !== undefined && !CRITICALITY.includes(proposal.criticality)) {
        throw new Error(`criticality must be one of ${CRITICALITY.join(', ')}`);
      }
      const c = { ...base, id: `cmt-${randomUUID()}`, type: 'commitment', statement: proposal.statement,
        recipientTeam: proposal.recipientTeam ?? null, providerTeam: proposal.providerTeam ?? null,
        committedDate: proposal.committedDate,
        deliverableIssueKey: p.issueKey, dependentIssueKeys: proposal.dependentIssueKeys ?? [],
        ownerId: author, criticality: proposal.criticality ?? 'normal', risk: 'unknown', lifecycle: 'open',
        history: [] };
      logEvent(c, 'created', { by: accountId, via: 'Rovo agent' }, base.capturedAt);
      await putCommitment(c);
      return { captured: 'commitment', id: c.id, confirmation: 'proposed',
        message: 'Saved as a proposal. The owner or a project admin must confirm it in the Covenant panel.' };
    }
    case 'decision': {
      const d = { ...base, id: `dec-${randomUUID()}`, type: 'decision', statement: proposal.statement ?? '',
        rules: validateRules(proposal.rules), status: 'active', revision: 1, ownerId: author };
      await putDecision(d);
      return { captured: 'decision', id: d.id, confirmation: 'proposed',
        message: 'Saved as a proposal. Its rules apply only after someone confirms it in the Covenant panel.' };
    }
    case 'renegotiation': {
      // A request to change an existing promise becomes a PROPOSED change: the other side of the
      // promise accepts or rejects it in the Covenant panel (src/actions/changes.js).
      if (!proposal.newDate && !proposal.newStatement) {
        return { captured: null, classification: p.classification,
          message: 'Recognised as a renegotiation. Give newDate (YYYY-MM-DD) and/or newStatement, plus reason, to propose the change.' };
      }
      const ids = proposal.commitmentId ? [proposal.commitmentId]
        : (await recordsForIssue(p.issueKey)).filter((r) => r.recordType === 'commitment').map((r) => r.recordId);
      const candidates = [];
      for (const id of ids) {
        const c = await getCommitment(id);
        if (c && c.deliverableIssueKey === p.issueKey && c.lifecycle !== 'fulfilled') candidates.push(c);
      }
      if (candidates.length !== 1) {
        throw new Error(candidates.length ? 'several commitments are on this issue: pass commitmentId in proposalJson'
          : 'no open commitment has this issue as its deliverable');
      }
      const [visible] = await redact(candidates);
      if (visible.restricted) throw new Error('that commitment comes from a source you cannot view');
      const r = await proposeChangeCore(candidates[0], { newDate: proposal.newDate, newStatement: proposal.newStatement,
        reason: proposal.reason ?? 'Requested in a Jira comment' }, accountId);
      if (r.error) throw new Error(r.error);
      return { captured: 'change', id: candidates[0].id, changeId: r.changeId, message: r.message };
    }
    case 'tentative_estimate':
    case 'fulfilment_signal':
    case 'not_agreement':
      // Recognised but not stored: these are signals for a person to act on, not new agreements.
      return { captured: null, classification: p.classification,
        message: 'Recognised but not stored. Covenant tracks only commitments and decisions.' };
    default:
      throw new Error(`unknown classification ${p.classification}`);
  }
}
