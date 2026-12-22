import api, { route } from '@forge/api';
import { listProjects, commitmentsForProject, getCommitment, dismissSuggestion, undismissSuggestion, dismissedSuggestions, outcomesForProject, teamLeads, setTeamLeads,
  loopAcks, acknowledgeLoop } from '../adapters/store.js';
import { redact, isProjectAdmin, isTeamLeadFor } from '../adapters/permissions.js';
import { reevaluate } from '../triggers/evaluate.js';
import { fetchIssue } from '../adapters/jira.js';
import { searchIssues } from '../adapters/jiraSearch.js';
import { findSuggestions } from '../actions/suggestions.js';
import { confirmCommitmentCore } from '../actions/agent.js';
import { createCommitmentCore } from '../actions/create.js';
import { archiveCommitmentCore, restoreCommitmentCore, deleteCommitmentCore } from '../actions/remove.js';
import { previewChangeSetCore, applyChangeSetCore } from '../actions/changeSet.js';
import { checkEvidence, dueSoon } from '../actions/evidence.js';
import { getConnection, publishCommitments } from '../adapters/graphConnector.js';
import { queryKeys, cloudIdFrom } from '../adapters/teamworkGraph.js';
import { proposeChangeCore, decideChangeCore, setConfidenceCore } from '../actions/changes.js';
import { mayPropose, mayDecide } from '../engine/changes.js';
import { slipCount, recentHistory } from '../engine/history.js';
import { teamLoops, statusOf, teamKey } from '../engine/teams.js';
import { trackRecord } from '../engine/reliability.js';
import { sendDigests, digestEnabled, setDigestEnabled } from '../triggers/digest.js';

// Operator board: the backend shared by the project page ("Covenant cross-team commitments",
// scoped to one project) and the global page ("Covenant team dependencies", every project).
// Both pages show the same board: map, filters, commitments table, and a "New commitment" form.
//
// Resolvers run as the app, so every read is redacted as the user and every write checks the
// user's authority: Jira decides who may see an issue, and only the owner or a project
// administrator may confirm a commitment (the same rule as the issue panel).

const MAX_COMMITMENTS = 500;         // per board load, to keep one request within Forge limits
const MAX_REEVALUATE = 25;           // per call of "Re-evaluate all" (each reads Jira; Forge allows 25 s a call)
const ISSUE_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;
const BULK_BATCH = 6;                // suggestions recorded per call (each reads Jira and may comment)

// Only what the board needs; keeps the response small.
const lean = (c) => ({
  id: c.id, projectKey: c.projectKey, statement: c.statement, deliverableIssueKey: c.deliverableIssueKey,
  dependentIssueKeys: c.dependentIssueKeys ?? [], committedDate: c.committedDate, forecastDate: c.forecastDate ?? null,
  confirmation: c.confirmation, lifecycle: c.lifecycle, risk: c.risk, riskReasons: c.riskReasons ?? [],
  urgency: c.urgency ?? null, criticality: c.criticality ?? 'normal', ownerId: c.ownerId ?? null,
  providerTeam: c.providerTeam ?? null, recipientTeam: c.recipientTeam ?? null,
  jiraProviderTeam: c.jiraProviderTeam ?? null, jiraRecipientTeam: c.jiraRecipientTeam ?? null,
  impact: (c.impact ?? []).map((i) => ({ issueKey: i.issueKey, days: i.days })),
  upstream: c.upstream ?? [], lastEvaluatedAt: c.lastEvaluatedAt ?? null,
  // progress signals, renegotiation and history (details view, what-if, Needs attention)
  forecastOn: c.forecast?.date ?? null, forecastSource: c.forecast?.source ?? null, signals: c.signals ?? [],
  confidence: c.confidence ?? null, confidenceNote: c.confidenceNote ?? null, confidenceUpdatedAt: c.confidenceUpdatedAt ?? null,
  remainingDays: c.remainingDays ?? null, releases: c.releases ?? [], capturedBy: c.capturedBy ?? null,
  pendingChange: c.pendingChange ?? null, slips: slipCount(c), history: recentHistory(c, 15),
  // Teamwork Graph snapshot (engine/graphEvidence.js): owning team and linked code activity
  graphEvidence: c.graphEvidence ?? null,
  sourceMissing: Boolean(c.sourceMissing),   // the Jira comment or issue it was recorded from was deleted
});

// Caches "is the user an admin of project X?" for one request.
const adminCache = () => {
  const seen = new Map();
  return (projectKey) => {
    if (!seen.has(projectKey)) seen.set(projectKey, isProjectAdmin(projectKey));
    return seen.get(projectKey);
  };
};

async function load(projectKey) {
  const all = [];
  for (const key of projectKey ? [projectKey] : await listProjects()) {
    all.push(...(await commitmentsForProject(key)));
    if (all.length >= MAX_COMMITMENTS) break;
  }
  return { all: all.slice(0, MAX_COMMITMENTS), truncated: all.length > MAX_COMMITMENTS };
}

// A commitment the user may act on from this page: on the project page it must be in that project.
// Archived ones only for restoring or deleting them (archived: true).
async function scopedCommitment(id, projectKey, { archived = false } = {}) {
  const c = typeof id === 'string' ? await getCommitment(id) : null;
  if (!c || (projectKey && c.projectKey !== projectKey) || Boolean(c.archived) !== archived) return null;
  const [visible] = await redact([c]);
  return visible.restricted ? null : c;
}

const fail = (error) => ({ error });
const safe = (fn) => async (req) => {
  try { return await fn(req); } catch (e) { return fail(String(e.message ?? e)); }
};

// scopeOf(context) returns the project key for the project page, or null for the global page.
export function defineBoard(resolver, scopeOf) {
  resolver.define('getBoard', safe(async ({ context }) => {
    const projectKey = scopeOf(context);
    const { all, truncated } = await load(projectKey);
    const redacted = await redact(all);
    const visible = redacted.filter((c) => !c.restricted);
    // Hidden ones: where they are and what kind of source closes them, nothing of their content.
    const hiddenList = redacted.filter((c) => c.restricted).map((c) => ({ projectKey: c.projectKey, sourceKind: c.sourceKind }));
    const admin = adminCache();
    const commitments = [];
    for (const c of visible) {
      const isAdmin = await admin(c.projectKey);
      // A lead of either team acts for its promises like a project admin, except archiving.
      const lead = !isAdmin && (await isTeamLeadFor(c, context.accountId));
      const authority = isAdmin || lead;
      commitments.push({ ...lean(c),
        canManage: c.ownerId === context.accountId || authority,
        canPropose: c.lifecycle !== 'fulfilled' && !c.pendingChange && mayPropose(c, context.accountId, authority),
        canDecide: mayDecide(c, context.accountId, authority),
        canArchive: isAdmin,                     // project administrators only (actions/remove.js)
        asLead: lead,
        isOwner: c.ownerId === context.accountId });
    }
    // Who acknowledged which loop, for the loops on screen only.
    const acks = await loopAcks();
    // Track record: how promises in scope turned out. Totals per team only, and none from a promise
    // whose source this person cannot see.
    const restrictedIds = new Set(redacted.filter((c) => c.restricted).map((c) => c.id));
    const outcomes = [];
    for (const key of projectKey ? [projectKey] : await listProjects()) {
      outcomes.push(...(await outcomesForProject(key)).filter((o) => !restrictedIds.has(o.id)));
    }
    const record = trackRecord(outcomes, visible.filter((c) => c.lifecycle !== 'fulfilled' && c.confirmation === 'confirmed')
      .map((c) => ({ ...c, status: statusOf(c) })));
    const loopIds = new Set(teamLoops(visible.filter((c) => c.lifecycle !== 'fulfilled')).map((l) => l.id));
    return {
      scope: projectKey ? { kind: 'project', projectKey } : { kind: 'global' },
      me: context.accountId,
      isAdmin: projectKey ? await admin(projectKey) : false,
      projects: [...new Set(commitments.map((c) => c.projectKey))].sort(),
      commitments,
      hidden: all.length - visible.length, hiddenList,
      truncated,
      trackRecord: record,
      digestOn: projectKey ? await digestEnabled(projectKey) : null,
      teamLeads: projectKey ? await teamLeads(projectKey) : null,   // { [teamKey]: { name, leads } }
      loopAcks: Object.fromEntries(Object.entries(acks).filter(([id]) => loopIds.has(id))),
      today: new Date().toISOString().slice(0, 10),
      graph: await graphStatus(),
    };
  }));

  // Creates a commitment from the "New commitment" form. It starts as a proposal, like one the
  // agent captures; when the creator is also the owner (or a project admin) they may confirm it
  // in the same step.
  // New commitment form (and suggestions turned into promises). See actions/create.js.
  resolver.define('createCommitment', safe(async ({ payload = {}, context }) => createCommitmentCore(payload, context.accountId, scopeOf(context))));

  // Confirms a proposed commitment from the board. Same rule as the issue panel.
  resolver.define('confirmCommitment', safe(async ({ payload = {}, context }) => {
    const c = await scopedCommitment(payload.id, scopeOf(context));
    if (!c) return fail('Commitment not found.');
    await confirmCommitmentCore(c, context.accountId);
    return { ok: true };
  }));

  // Archive, restore and delete: project administrators only (checked in actions/remove.js).
  // Team leads (project page, project administrators): a lead may confirm, propose and decide
  // changes for promises their team makes or waits for (adapters/permissions.js hasAuthority).
  resolver.define('setTeamLead', safe(async ({ payload = {}, context }) => {
    const projectKey = scopeOf(context);
    if (!projectKey || !(await isProjectAdmin(projectKey))) return fail('Only a project administrator can name team leads, from the project page.');
    const name = (typeof payload.team === 'string' ? payload.team.trim() : '').slice(0, 100);
    const who = typeof payload.accountId === 'string' ? payload.accountId.slice(0, 128) : '';
    if (!name || !who) return fail('Pick a team and a person.');
    const all = await teamLeads(projectKey);
    const k = teamKey(name);
    const leads = new Set(all[k]?.leads ?? []);
    if (payload.remove) leads.delete(who); else leads.add(who);
    if (leads.size) all[k] = { name, leads: [...leads].slice(0, 10) }; else delete all[k];
    await setTeamLeads(projectKey, all);
    return { ok: true, message: payload.remove ? `Removed a lead of ${name}.` : `Added a lead of ${name}. They can now confirm and answer changes for ${name}'s promises.` };
  }));

  // Weekly digest (triggers/digest.js), project page only: send it now (for a demo, or after a
  // busy day), or turn it off and on. Project administrators only.
  resolver.define('sendDigestNow', safe(async ({ context }) => {
    const projectKey = scopeOf(context);
    if (!projectKey || !(await isProjectAdmin(projectKey))) return fail('Only a project administrator can send the digest, from the project page.');
    const r = await sendDigests(projectKey);
    return { ...r, message: r.people
      ? `Sent the weekly digest to ${r.sent} of ${r.people} people${r.failed ? ` (${r.failed} failed: see the app logs)` : ''}. It arrives as a Jira email.`
      : 'Nobody has anything due, slipping or waiting this week, so no digest was sent.' };
  }));
  resolver.define('setDigest', safe(async ({ payload = {}, context }) => {
    const projectKey = scopeOf(context);
    if (!projectKey || !(await isProjectAdmin(projectKey))) return fail('Only a project administrator can change the digest.');
    await setDigestEnabled(projectKey, Boolean(payload.on));
    return { ok: true, message: payload.on ? 'The weekly digest is on: each person gets one email a week.' : 'The weekly digest is off for this project.' };
  }));

  // Archived promises the person administers and may see, newest first (More → Archived promises).
  resolver.define('getArchived', safe(async ({ context }) => {
    const projectKey = scopeOf(context);
    const admin = adminCache();
    const out = [];
    for (const key of projectKey ? [projectKey] : await listProjects()) {
      if (!(await admin(key))) continue;
      const visible = (await redact(await commitmentsForProject(key, { which: 'archived' }))).filter((c) => !c.restricted);
      out.push(...visible.map((c) => ({ id: c.id, projectKey: c.projectKey, deliverableIssueKey: c.deliverableIssueKey, statement: c.statement,
        providerTeam: c.providerTeam ?? c.jiraProviderTeam?.name ?? null, recipientTeam: c.recipientTeam ?? c.jiraRecipientTeam?.name ?? null,
        committedDate: c.committedDate, archived: c.archived })));
    }
    return { archived: out.sort((a, b) => String(b.archived?.at).localeCompare(String(a.archived?.at))).slice(0, 200) };
  }));

  resolver.define('archiveCommitment', safe(async ({ payload = {}, context }) => {
    const c = await scopedCommitment(payload.id, scopeOf(context));
    if (!c) return fail('Commitment not found.');
    return archiveCommitmentCore(c, context.accountId, payload.reason);
  }));
  resolver.define('restoreCommitment', safe(async ({ payload = {}, context }) => {
    const c = await scopedCommitment(payload.id, scopeOf(context), { archived: true });
    if (!c) return fail('Archived promise not found.');
    return restoreCommitmentCore(c, context.accountId);
  }));
  resolver.define('deleteCommitment', safe(async ({ payload = {}, context }) => {
    const c = await scopedCommitment(payload.id, scopeOf(context), { archived: true });
    if (!c) return fail('Archived promise not found. Archive it first.');
    return deleteCommitmentCore(c, context.accountId);
  }));

  // Renegotiation (see src/actions/changes.js): one side proposes a new date or wording with a
  // reason; the other side, or a project admin, accepts or rejects it.
  resolver.define('proposeChange', safe(async ({ payload = {}, context }) => {
    const c = await scopedCommitment(payload.id, scopeOf(context));
    if (!c) return fail('Commitment not found.');
    return proposeChangeCore(c, payload, context.accountId);
  }));

  resolver.define('decideChange', safe(async ({ payload = {}, context }) => {
    const c = await scopedCommitment(payload.id, scopeOf(context));
    if (!c) return fail('Commitment not found.');
    return decideChangeCore(c, payload, context.accountId);
  }));

  // Review changes: the knock-on changes of a new date (engine/cascade.js), then accepting the
  // change with the ones the person ticked, with one confirmation and one summary comment.
  //   previewChange  { id, newDate? }  plan for the change waiting on it, or for a date being proposed
  //   applyChangeSet { id, include?, tasks?, note? }
  resolver.define('previewChange', safe(async ({ payload = {}, context }) => {
    const c = await scopedCommitment(payload.id, scopeOf(context));
    if (!c) return fail('Commitment not found.');
    return previewChangeSetCore(c, { newDate: typeof payload.newDate === 'string' ? payload.newDate : undefined }, context.accountId);
  }));

  resolver.define('applyChangeSet', safe(async ({ payload = {}, context }) => {
    const c = await scopedCommitment(payload.id, scopeOf(context));
    if (!c) return fail('Commitment not found.');
    const ids = (v) => (Array.isArray(v) ? v.map(String).slice(0, 100) : undefined);
    return applyChangeSetCore(c, { include: ids(payload.include), tasks: ids(payload.tasks), note: payload.note }, context.accountId);
  }));

  // The owner's confidence that the promise makes its date (high, medium, low).
  resolver.define('setConfidence', safe(async ({ payload = {}, context }) => {
    const c = await scopedCommitment(payload.id, scopeOf(context));
    if (!c) return fail('Commitment not found.');
    return setConfidenceCore(c, payload, context.accountId);
  }));

  // Marks a loop (circular dependency) as being handled, with a note; clear: true removes that.
  // Anyone who can see the board may do this: it is a note for the others, not a change to a promise.
  resolver.define('acknowledgeLoop', safe(async ({ payload = {}, context }) => {
    const id = typeof payload.id === 'string' ? payload.id.slice(0, 500) : '';
    if (!id) return fail('Which loop?');
    const note = (typeof payload.note === 'string' ? payload.note.trim() : '').slice(0, 300);
    await acknowledgeLoop(id, payload.clear ? null : { by: context.accountId, at: new Date().toISOString(), note: note || null });
    return { ok: true };
  }));

  // Suggested promises: Blocks links in Jira between issues of different teams (or people, or
  // projects) that no promise covers yet (engine/suggest.js). Read as the user.
  resolver.define('getSuggestions', safe(async ({ context }) => {
    const projectKey = scopeOf(context);
    const { all } = await load(projectKey);
    // dismissed: links marked "Not a promise", so the task map draws them as decided, not as gaps.
    return { suggestions: await findSuggestions(projectKey, all), dismissed: await dismissedSuggestions(projectKey ?? 'global') };
  }));

  // Bulk capture: records the suggestions named by id, as suggested (statement, teams, owner, date),
  // a few per call so each stays within Forge's time limit; the page calls again with the rest.
  // Suggestions are worked out again here (never trusted from the page), and each new promise is
  // checked like one from the New commitment form. One without a suggested date is skipped.
  resolver.define('recordSuggestions', safe(async ({ payload = {}, context }) => {
    const ids = new Set((Array.isArray(payload.ids) ? payload.ids : []).map(String).slice(0, 200));
    const projectKey = scopeOf(context);
    const { all } = await load(projectKey);
    const picked = (await findSuggestions(projectKey, all)).filter((sg) => ids.has(sg.id));
    const batch = picked.slice(0, BULK_BATCH);
    const recorded = []; const skipped = [];
    for (const sg of batch) {
      if (!sg.suggestedDate) { skipped.push({ id: sg.id, why: 'no due date in Jira to suggest' }); continue; }
      const r = await createCommitmentCore({ fromSuggestion: true, statement: sg.statement, deliverableIssueKey: sg.deliverable,
        dependentIssueKeys: [sg.waiting], committedDate: sg.suggestedDate, ownerId: sg.ownerId ?? undefined,
        providerTeam: sg.providerTeam ?? '', recipientTeam: sg.recipientTeam ?? '' }, context.accountId, projectKey);
      if (r?.error) skipped.push({ id: sg.id, why: r.error }); else recorded.push(sg.id);
    }
    // Ids handled in this call; the page sends the rest next (ids no longer suggested are dropped).
    const handled = new Set(batch.map((sg) => sg.id));
    const rest = picked.filter((sg) => !handled.has(sg.id)).map((sg) => sg.id);
    return { recorded, skipped, rest };
  }));

  resolver.define('dismissSuggestions', safe(async ({ payload = {}, context }) => {
    const ids = (Array.isArray(payload.ids) ? payload.ids : []).map(String)
      .filter((id) => /^[A-Z][A-Z0-9_]+-\d+>[A-Z][A-Z0-9_]+-\d+$/.test(id)).slice(0, 200);
    for (const id of ids) await dismissSuggestion(scopeOf(context) ?? 'global', id);
    return { ok: true, count: ids.length };
  }));

  // Undo for "Not a promise" (one link, or several from the bulk dismiss).
  resolver.define('undismissSuggestions', safe(async ({ payload = {}, context }) => {
    const ids = (Array.isArray(payload.ids) ? payload.ids : []).map(String)
      .filter((id) => /^[A-Z][A-Z0-9_]+-\d+>[A-Z][A-Z0-9_]+-\d+$/.test(id)).slice(0, 200);
    for (const id of ids) await undismissSuggestion(scopeOf(context) ?? 'global', id);
    return { ok: true, count: ids.length };
  }));

  // Teamwork Graph, read side: owning team and linked code activity for the open promises due in
  // the next two weeks (at most 10 per click), read AS THE USER and saved on each promise.
  resolver.define('checkDeliveryEvidence', safe(async ({ context }) => {
    const { all } = await load(scopeOf(context));
    const visible = (await redact(all)).filter((c) => !c.restricted);
    const list = dueSoon(visible, new Date().toISOString().slice(0, 10));
    if (!list.length) return { ok: true, configured: true, checked: 0, rows: [], note: 'No open, confirmed promise is due in the next 14 days.' };
    return { ok: true, ...(await checkEvidence(list, cloudIdFrom(context))) };
  }));

  // Teamwork Graph, write side: sends the promises in scope to the graph now, instead of waiting
  // for their next save. Project admins only (on the global page: admin of each promise's project).
  resolver.define('syncGraph', safe(async ({ context }) => {
    if (!(await getConnection())) return fail('The Covenant connector is not connected yet. A site admin connects it in Atlassian Administration → Apps → Connected apps → Covenant → Connections.');
    const { all } = await load(scopeOf(context));
    const admin = adminCache();
    const mine = [];
    for (const c of all) if (await admin(c.projectKey)) mine.push(c);
    if (!mine.length) return fail('Only a project administrator can send promises to Teamwork Graph.');
    const r = await publishCommitments(mine, { force: true });
    return { ok: !r.error || r.sent > 0, ...r,
      message: `${r.sent} promise(s) sent to Teamwork Graph${r.rejected ? `, ${r.rejected} rejected (see the app logs)` : ''}.` };
  }));

  // Re-evaluates one commitment now (risk, urgency, escalations).
  resolver.define('reevaluateCommitment', safe(async ({ payload = {}, context }) => {
    const c = await scopedCommitment(payload.id, scopeOf(context));
    if (!c) return fail('Commitment not found.');
    await reevaluate(c.id);
    return { ok: true };
  }));

  // Re-evaluates every commitment in scope instead of waiting for the daily job, MAX_REEVALUATE per
  // call: the page calls again with the offset returned until it is done (see runSteps on the board).
  resolver.define('reevaluateAll', safe(async ({ payload = {}, context }) => {
    const offset = Number.isInteger(payload.offset) && payload.offset > 0 ? payload.offset : 0;
    const { all } = await load(scopeOf(context));
    const visible = (await redact(all)).filter((c) => !c.restricted);
    const batch = visible.slice(offset, offset + MAX_REEVALUATE);
    for (const c of batch) await reevaluate(c.id, undefined, { cascade: false });
    const next = offset + batch.length;
    return next < visible.length
      ? { next: 'more', offset: next, total: visible.length }
      : { done: true, count: visible.length };
  }));

  // Suggestions for the New commitment form: open issues in scope, the Jira teams on them, and the
  // people of the project (lead and assignable users). Read as the user, so only what they can see.
  resolver.define('getCreateOptions', safe(async ({ context }) => {
    const projectKey = scopeOf(context);
    const jql = projectKey
      ? `project = "${projectKey}" AND resolution = Unresolved ORDER BY duedate ASC, updated DESC`
      : 'resolution = Unresolved AND updated >= -90d ORDER BY updated DESC';
    const issues = await searchIssues(jql, 100);
    // Names of the people who own commitments in scope, so the form can suggest them by team.
    const { all } = await load(projectKey);
    const owners = await displayNames([...new Set(all.map((c) => c.ownerId).filter(Boolean))].slice(0, 50));
    return { issues, jiraTeams: [...new Set(issues.map((i) => i.team).filter(Boolean))].sort(),
      people: projectKey ? await projectPeople(projectKey) : [], owners };
  }));

  // Everything the form needs once a deliverable is picked: the dependency graph from Jira (as the
  // user), each task's summary, assignee, team and dates, and the people to ask for confirmation.
  // The date plan itself is computed in the browser (engine/planning.js) so it updates live.
  resolver.define('planCommitment', safe(async ({ payload = {}, context }) => {
    const deliverable = String(payload.deliverableIssueKey ?? '').trim().toUpperCase();
    const waiting = (payload.dependentIssueKeys ?? []).map((k) => String(k).trim().toUpperCase()).filter((k) => ISSUE_KEY.test(k)).slice(0, 10);
    if (!ISSUE_KEY.test(deliverable)) return fail('Pick a deliverable issue first.');
    const graph = {};
    let frontier = [deliverable, ...waiting];
    for (let depth = 0; depth <= 3 && frontier.length; depth += 1) {
      const found = await Promise.all(frontier.filter((k) => !graph[k]).slice(0, 25).map((k) => fetchIssue(k, 'user')));
      frontier = [];
      for (const i of found.filter(Boolean)) { graph[i.key] = i; frontier.push(...i.blocks); }
      if (Object.keys(graph).length > 40) break;
    }
    if (!graph[deliverable]) return fail(`${deliverable} was not found, or you cannot view it.`);
    const details = await searchIssues(`key in (${Object.keys(graph).join(',')})`, 50);
    const issues = Object.fromEntries(details.map((d) => [d.key, d]));
    const assignees = details.filter((d) => d.assignee).map((d) => ({ ...d.assignee, why: `assignee of ${d.key}` }));
    const first = (p) => (p.why === `assignee of ${deliverable}` ? 0 : 1);   // the deliverable's assignee first
    const people = dedupePeople([...assignees.sort((a, b) => first(a) - first(b)),
      ...(await projectPeople(graph[deliverable].projectKey))]);
    return { graph: Object.fromEntries(Object.entries(graph).map(([k, v]) => [k, { dueDate: v.dueDate, remainingDays: v.remainingDays,
      blocks: v.blocks, team: v.team?.name ?? null, projectKey: v.projectKey }])), issues, people };
  }));

  // The Jira tasks behind the commitments on screen, for the task map: summary, team, dates and
  // Blocks links. Read as the user (keys they cannot see are left out), at most 80 tasks.
  resolver.define('getTaskGraph', safe(async ({ payload = {} }) => {
    const keys = [...new Set((payload.keys ?? []).map((k) => String(k).toUpperCase()).filter((k) => ISSUE_KEY.test(k)))].slice(0, 120);
    const tasks = {};
    for (let i = 0; i < keys.length; i += 40) {
      // JQL fails as a whole when one key is missing, so fall back to one request per key.
      const chunk = keys.slice(i, i + 40);
      let found = await searchIssues(`key in (${chunk.join(',')})`, 40).catch(() => null);
      if (!found || !found.length) {
        found = (await Promise.all(chunk.map((k) => searchIssues(`key = ${k}`, 1).catch(() => [])))).flat();
      }
      for (const t of found) tasks[t.key] = t;
    }
    return { tasks, truncated: (payload.keys ?? []).length > 120 };
  }));
}

// Is Teamwork Graph wired up? reading: the persisted query keys are set; publishing: an admin
// connected the Covenant connector, so promises are written into the graph.
async function graphStatus() {
  const keys = queryKeys();
  const conn = await getConnection().catch(() => null);
  return { reading: Boolean(keys.teams || keys.activity), publishing: Boolean(conn), connectedAt: conn?.at ?? null };
}

// ---------- helpers for the form and the task map ----------

// accountId -> display name, read as the user.
async function displayNames(accountIds) {
  const out = {};
  for (let i = 0; i < accountIds.length; i += 10) {
    const q = new URLSearchParams(accountIds.slice(i, i + 10).map((id) => ['accountId', id]));
    const res = await api.asUser().requestJira(route`/rest/api/3/user/bulk?${q}`);
    if (res.ok) for (const u of (await res.json()).values ?? []) out[u.accountId] = u.displayName;
  }
  return out;
}

const dedupePeople = (list) => {
  const seen = new Set();
  return list.filter((p) => p?.accountId && !seen.has(p.accountId) && seen.add(p.accountId)).slice(0, 12);
};

// The project lead, then users who can be assigned issues in the project.
async function projectPeople(projectKey) {
  const out = [];
  const pr = await api.asUser().requestJira(route`/rest/api/3/project/${projectKey}`);
  if (pr.ok) {
    const lead = (await pr.json()).lead;
    if (lead?.accountId) out.push({ accountId: lead.accountId, displayName: lead.displayName, why: 'project lead' });
  }
  const ur = await api.asUser().requestJira(route`/rest/api/3/user/assignable/search?${new URLSearchParams({ project: projectKey, maxResults: '20' })}`);
  if (ur.ok) {
    for (const u of await ur.json()) {
      if (u.accountType === 'atlassian' && u.active !== false) out.push({ accountId: u.accountId, displayName: u.displayName, why: `member of ${projectKey}` });
    }
  }
  return dedupePeople(out);
}
