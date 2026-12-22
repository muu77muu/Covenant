import { listProjects, commitmentsForProject, getCommitment, putCommitment, recordsForIssue, loopAcks } from '../adapters/store.js';
import { redact, isProjectAdmin, hasAuthority } from '../adapters/permissions.js';
import { reevaluate } from '../triggers/evaluate.js';
import { nudgeOwner } from '../triggers/notify.js';
import { proposeChangeCore, decideChangeCore, setConfidenceCore } from './changes.js';
import { checkEvidence, dueSoon } from './evidence.js';
import { findSuggestions } from './suggestions.js';
import { previewChangeSetCore, applyChangeSetCore } from './changeSet.js';
import { mayDecide } from '../engine/changes.js';
import { teamsOf, statusOf, teamLoops, loopWayOut, overloadedTeams } from '../engine/teams.js';
import { describeReasons } from '../engine/risk.js';
import { slipImpact } from '../engine/impact.js';
import { logEvent, describeChange } from '../engine/history.js';

// The Rovo agent's actions for every step of a promise's life, beyond investigating and recovering
// (src/actions/investigate.js, core.js):
//
//   triage      get-attention            what needs me now, across projects
//   discover    suggest-commitments      Jira Blocks links between teams that nobody has promised yet
//   agree       confirm-commitment       the owner (or a project admin) confirms a proposed promise
//   track       check-delivery-evidence  Teamwork Graph: is code actually moving on promises due soon?
//               set-confidence           the owner says how sure they are
//   plan        simulate-slip            what moves if this promise slips N days
//   renegotiate propose-change           ask for a new date or wording, with a reason
//               respond-to-change        the other side accepts or rejects it
//   follow up   nudge-owner              @mention the owner on the issue to ask for an update
//
// Every action runs for the person talking to the agent: reads are redacted for them, and every
// write checks they may do it with the same rules as the board and the issue panel. Actions that
// change something are declared with actionVerb CREATE or UPDATE, so Rovo asks the person to
// confirm before it runs them. Each returns plain data; errors are thrown and shown as text.

const MAX_COMMITMENTS = 500;
const TOP = 8;                                  // items per list in get-attention
const NUDGE_GAP_MS = 24 * 60 * 60 * 1000;       // one nudge per promise per day
const ISSUE_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;
const today = () => new Date().toISOString().slice(0, 10);

// Every commitment the person may see, in one project or all of them.
async function visibleCommitments(projectKey) {
  const all = [];
  for (const key of projectKey ? [String(projectKey).toUpperCase()] : await listProjects()) {
    all.push(...(await commitmentsForProject(key)));
    if (all.length >= MAX_COMMITMENTS) break;
  }
  return (await redact(all.slice(0, MAX_COMMITMENTS))).filter((c) => !c.restricted);
}

// The promise an action is about: by commitmentId, or the single open promise whose deliverable is
// issueKey. Throws a readable error when it is missing, ambiguous or hidden from the person.
export async function resolveCommitment({ commitmentId, issueKey } = {}) {
  let c = null;
  if (commitmentId) c = await getCommitment(String(commitmentId));
  else if (issueKey) {
    const key = String(issueKey).trim().toUpperCase();
    if (!ISSUE_KEY.test(key)) throw new Error('issueKey must look like ABC-123');
    const found = [];
    for (const r of (await recordsForIssue(key)).filter((x) => x.recordType === 'commitment')) {
      const x = await getCommitment(r.recordId);
      if (x && x.deliverableIssueKey === key && x.lifecycle !== 'fulfilled') found.push(x);
    }
    if (found.length > 1) {
      throw new Error(`${key} is the deliverable of ${found.length} promises: pass commitmentId (${found.map((x) => x.id).join(', ')})`);
    }
    c = found[0] ?? null;
  } else throw new Error('pass commitmentId or issueKey');
  if (!c) throw new Error('no such promise (it may be delivered already, or the id is wrong)');
  const [visible] = await redact([c]);
  if (visible.restricted) throw new Error('that promise comes from a source you cannot view');
  return c;
}

// A promise as the agent sees it: small and self-explaining.
export const brief = (c) => {
  const { provider, recipient } = teamsOf(c);
  return { commitmentId: c.id, statement: c.statement, from: provider.name, to: recipient.name,
    deliverableIssueKey: c.deliverableIssueKey, committedDate: c.committedDate, status: statusOf(c),
    urgency: c.urgency ? { level: c.urgency.level, score: c.urgency.score } : null,
    why: describeReasons([...(c.riskReasons ?? []).filter((r) => r !== 'not_confirmed'), ...(c.signals ?? [])]),
    pendingChange: c.pendingChange ? describeChange(c.pendingChange) : null };
};
const byUrgency = (a, b) => (b.urgency?.score ?? -1) - (a.urgency?.score ?? -1);

// get-attention: what needs this person now. Lists only; the agent explains and suggests next steps.
export async function attentionCore({ projectKey } = {}, accountId) {
  const list = await visibleCommitments(projectKey);
  const open = list.filter((c) => c.lifecycle !== 'fulfilled');
  const admin = new Map();
  const isAdmin = async (key) => { if (!admin.has(key)) admin.set(key, await isProjectAdmin(key)); return admin.get(key); };

  const mine = open.filter((c) => c.ownerId === accountId);
  const toConfirm = [];
  for (const c of open.filter((x) => x.confirmation !== 'confirmed')) {
    if (c.ownerId === accountId || (await isAdmin(c.projectKey))) toConfirm.push(c);
  }
  const toDecide = [];
  for (const c of open.filter((x) => x.pendingChange && x.pendingChange.proposedBy !== accountId)) {
    if (mayDecide(c, accountId, await isAdmin(c.projectKey))) toDecide.push(c);
  }
  const troubled = (c) => ['at_risk', 'breached'].includes(statusOf(c));
  const confirmedOpen = open.filter((c) => c.confirmation === 'confirmed');
  const acks = await loopAcks();
  const loops = teamLoops(confirmedOpen).map((lp) => ({ loop: lp.title, promises: lp.commitmentIds.length,
    wayOut: loopWayOut(lp, confirmedOpen)?.text ?? null, handledBy: acks[lp.id]?.by ?? null }));

  return {
    scope: projectKey ? String(projectKey).toUpperCase() : 'all projects',
    myPromisesInTrouble: mine.filter(troubled).sort(byUrgency).slice(0, TOP).map(brief),
    myPromisesGoneQuiet: mine.filter((c) => !troubled(c) && (c.signals ?? []).length).sort(byUrgency).slice(0, TOP).map(brief),
    waitingForMyConfirmation: toConfirm.slice(0, TOP).map(brief),
    changesForMeToDecide: toDecide.slice(0, TOP).map(brief),
    promisesToMeInTrouble: open.filter((c) => c.capturedBy === accountId && c.ownerId !== accountId && troubled(c))
      .sort(byUrgency).slice(0, TOP).map(brief),
    mostUrgentOverall: confirmedOpen.filter(troubled).sort(byUrgency).slice(0, 5).map(brief),
    loops,
    overloadedTeams: overloadedTeams(list, today()).map((t) => ({ team: t.team, open: t.open, dueSoon: t.dueSoon, inTrouble: t.troubled })),
    counts: { visible: list.length, open: open.length },
  };
}

// confirm-commitment: the owner, or a project admin as delegate, confirms a proposed promise.
// Shared with the board's Confirm button.
export async function confirmCommitmentCore(c, accountId) {
  if (c.confirmation === 'confirmed') return { ok: true, message: 'Already confirmed.' };
  const delegate = c.ownerId !== accountId;
  if (delegate && !(await hasAuthority(c, accountId))) {
    throw new Error('only the owner of the promise, a lead of one of its teams or a project administrator can confirm it');
  }
  Object.assign(c, { confirmation: 'confirmed', confirmedBy: accountId, confirmedAt: new Date().toISOString(),
    authority: delegate ? 'delegate' : 'owner' });
  logEvent(c, 'confirmed', { by: accountId, authority: c.authority }, c.confirmedAt);
  await putCommitment(c);
  const fresh = (await reevaluate(c.id)) ?? c;
  return { ok: true, message: `Confirmed. Covenant now tracks it: ${statusOf(fresh).replace('_', ' ')}.`, promise: brief(fresh) };
}

// simulate-slip: which promises and releases move if this one slips `days` days.
export async function simulateSlipCore({ days, ...ref } = {}) {
  const root = await resolveCommitment(ref);
  const n = Math.round(Number(days));
  if (!Number.isFinite(n) || n < 1 || n > 60) throw new Error('days must be a whole number from 1 to 60');
  // Chains cross projects, so every promise the person can see takes part. The engine reads the
  // forecast as forecastOn (the board's field name).
  const list = (await visibleCommitments(null)).map((c) => ({ ...c, forecastOn: c.forecast?.date ?? null }));
  const r = slipImpact(list, root.id, n);
  if (!r) throw new Error('that promise is delivered or has no committed date');
  return {
    promise: brief(root), slipDays: n,
    otherPromisesAffected: r.affected.map((a) => ({ commitmentId: a.id, statement: a.statement, from: a.provider,
      to: a.recipient, deliverableIssueKey: a.deliverableIssueKey, newDate: a.newDate, lateBy: a.lateBy,
      newlyLate: a.newlyLate, via: a.via })),
    releasesAffected: r.releases,
    highStakes: r.highStakes,
    note: r.affected.length || r.releases.length ? undefined : 'Nothing else tracked moves: no other promise or release waits on it.',
  };
}

// suggest-commitments: Jira Blocks links between teams that no promise covers yet.
export async function suggestCore({ projectKey } = {}) {
  const key = projectKey ? String(projectKey).toUpperCase() : null;
  const list = await visibleCommitments(key);
  const suggestions = await findSuggestions(key, list);
  return { scope: key ?? 'all projects', suggestions: suggestions.slice(0, 10),
    more: Math.max(suggestions.length - 10, 0),
    howToRecord: 'Each can be recorded from the board\'s Suggestions tab, or captured here with capture-agreement on the blocking issue.' };
}

// check-delivery-evidence: Teamwork Graph evidence for one promise, or for the promises due soon.
export async function deliveryEvidenceCore({ commitmentId, issueKey, projectKey } = {}, cloudId) {
  if (commitmentId || issueKey) return checkEvidence([await resolveCommitment({ commitmentId, issueKey })], cloudId);
  const list = dueSoon(await visibleCommitments(projectKey ?? null), today());
  if (!list.length) return { configured: true, checked: 0, rows: [], note: 'No open, confirmed promise is due in the next 14 days.' };
  return checkEvidence(list, cloudId);
}

// propose-change / respond-to-change / set-confidence: thin wrappers over the shared cores, which
// check who may do it.
const unwrap = (r) => { if (r.error) throw new Error(r.error); return r; };
export const proposeChangeAction = async (p, accountId) => unwrap(await proposeChangeCore(await resolveCommitment(p),
  { newDate: p.newDate || undefined, newStatement: p.newStatement || undefined, reason: p.reason }, accountId));
// Accepting a new date: with includeKnockOn the promises waiting on it (and their Jira due dates)
// move too, in one change set with one summary comment. Without it, the agent gets the knock-on
// plan back so it can tell the person what else would have to move, and offer to include it.
export const respondToChangeAction = async (p, accountId) => {
  const decision = String(p.decision ?? '').toLowerCase();
  if (!['accept', 'reject'].includes(decision)) throw new Error('decision must be accept or reject');
  const c = await resolveCommitment(p);
  if (decision === 'accept' && (p.includeKnockOn === true || String(p.includeKnockOn).toLowerCase() === 'true')) {
    return unwrap(await applyChangeSetCore(c, { note: p.note }, accountId));
  }
  const knockOn = decision === 'accept' && c.pendingChange?.newDate ? (await previewChangeSetCore(c, {}, accountId)).plan : null;
  const r = unwrap(await decideChangeCore(c, { accept: decision === 'accept', note: p.note }, accountId));
  if (!knockOn?.promises.length) return r;
  return { ...r, knockOnNotApplied: knockOn.promises.map((x) => ({ deliverableIssueKey: x.deliverableIssueKey,
    from: x.provider, to: x.recipient, committedDate: x.oldDate, wouldNeed: x.newDate })),
  hint: 'These promises wait on it and are now likely late. Propose new dates for them, or next time accept with includeKnockOn.' };
};

// preview-change: the knock-on plan for the change waiting on a promise, or for a date being considered.
export async function previewChangeAction(p, accountId) {
  const r = unwrap(await previewChangeSetCore(await resolveCommitment(p), { newDate: p.newDate || undefined }, accountId));
  if (!r.plan) return r;
  const { plan } = r;
  return { root: plan.root, mustMove: plan.promises.map((x) => ({ deliverableIssueKey: x.deliverableIssueKey,
    statement: x.statement, from: x.provider, to: x.recipient, oldDate: x.oldDate, newDate: x.newDate, movesBy: x.movesBy,
    via: x.via, how: x.mode === 'apply' ? 'moved at once' : x.mode === 'propose' ? 'proposed to its other side' : `not changed: ${x.note}` })),
  jiraDueDates: plan.tasks, releasesLate: plan.releases, peopleTold: plan.notify.length, canApply: r.canApply };
}
export const setConfidenceAction = async (p, accountId) => unwrap(await setConfidenceCore(await resolveCommitment(p),
  { level: String(p.level ?? '').toLowerCase(), note: p.note }, accountId));

// nudge-owner: posts a comment on the deliverable that @mentions the owner and asks for an update.
// Anyone who can see the promise may ask, at most once a day per promise, so it cannot be spammed.
export async function nudgeOwnerCore(p, accountId) {
  const c = await resolveCommitment(p);
  if (!c.ownerId) throw new Error('the promise has no owner to ask');
  if (c.ownerId === accountId) throw new Error('you own this promise: set your confidence or propose a change instead');
  if (c.lifecycle === 'fulfilled') throw new Error('the promise is already delivered');
  if (c.lastNudgedAt && Date.now() - Date.parse(c.lastNudgedAt) < NUDGE_GAP_MS) {
    throw new Error(`the owner was already asked on ${c.lastNudgedAt.slice(0, 10)}; wait a day before asking again`);
  }
  const message = (typeof p.message === 'string' ? p.message.trim() : '').slice(0, 400);
  if (!(await nudgeOwner(c, accountId, message))) throw new Error(`could not comment on ${c.deliverableIssueKey}`);
  c.lastNudgedAt = new Date().toISOString();
  logEvent(c, 'nudge', { by: accountId }, c.lastNudgedAt);
  await putCommitment(c);
  return { ok: true, message: `Asked the owner for an update with a comment on ${c.deliverableIssueKey}.` };
}
