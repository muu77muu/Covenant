import api, { route } from '@forge/api';
import { randomUUID } from 'node:crypto';
import { listProjects, commitmentsForProject, getCommitment, putCommitment, dismissSuggestion,
  loopAcks, acknowledgeLoop } from '../adapters/store.js';
import { redact, isProjectAdmin } from '../adapters/permissions.js';
import { reevaluate } from '../triggers/evaluate.js';
import { CRITICALITY } from '../engine/urgency.js';
import { fetchIssue } from '../adapters/jira.js';
import { searchIssues } from '../adapters/jiraSearch.js';
import { findSuggestions } from '../actions/suggestions.js';
import { confirmCommitmentCore } from '../actions/agent.js';
import { previewChangeSetCore, applyChangeSetCore } from '../actions/changeSet.js';
import { checkEvidence, dueSoon } from '../actions/evidence.js';
import { getConnection, publishCommitments } from '../adapters/graphConnector.js';
import { queryKeys, cloudIdFrom } from '../adapters/teamworkGraph.js';
import { requestConfirmation } from '../triggers/notify.js';
import { proposeChangeCore, decideChangeCore, setConfidenceCore } from '../actions/changes.js';
import { mayPropose, mayDecide } from '../engine/changes.js';
import { logEvent, slipCount, recentHistory } from '../engine/history.js';
import { teamLoops } from '../engine/teams.js';

// Operator board: the backend shared by the project page ("Covenant cross-team commitments",
// scoped to one project) and the global page ("Covenant team dependencies", every project).
// Both pages show the same board: map, filters, commitments table, and a "New commitment" form.
//
// Resolvers run as the app, so every read is redacted as the user and every write checks the
// user's authority: Jira decides who may see an issue, and only the owner or a project
// administrator may confirm a commitment (the same rule as the issue panel).

const MAX_COMMITMENTS = 500;         // per board load, to keep one request within Forge limits
const MAX_REEVALUATE = 100;          // per "Re-evaluate now" click
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;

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
async function scopedCommitment(id, projectKey) {
  const c = typeof id === 'string' ? await getCommitment(id) : null;
  if (!c || (projectKey && c.projectKey !== projectKey)) return null;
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
    const visible = (await redact(all)).filter((c) => !c.restricted);
    const admin = adminCache();
    const commitments = [];
    for (const c of visible) {
      const isAdmin = await admin(c.projectKey);
      commitments.push({ ...lean(c),
        canManage: c.ownerId === context.accountId || isAdmin,
        canPropose: c.lifecycle !== 'fulfilled' && !c.pendingChange && mayPropose(c, context.accountId, isAdmin),
        canDecide: mayDecide(c, context.accountId, isAdmin),
        isOwner: c.ownerId === context.accountId });
    }
    // Who acknowledged which loop, for the loops on screen only.
    const acks = await loopAcks();
    const loopIds = new Set(teamLoops(visible.filter((c) => c.lifecycle !== 'fulfilled')).map((l) => l.id));
    return {
      scope: projectKey ? { kind: 'project', projectKey } : { kind: 'global' },
      me: context.accountId,
      isAdmin: projectKey ? await admin(projectKey) : false,
      projects: [...new Set(commitments.map((c) => c.projectKey))].sort(),
      commitments,
      hidden: all.length - visible.length,
      truncated,
      loopAcks: Object.fromEntries(Object.entries(acks).filter(([id]) => loopIds.has(id))),
      today: new Date().toISOString().slice(0, 10),
      graph: await graphStatus(),
    };
  }));

  // Creates a commitment from the "New commitment" form. It starts as a proposal, like one the
  // agent captures; when the creator is also the owner (or a project admin) they may confirm it
  // in the same step.
  resolver.define('createCommitment', safe(async ({ payload = {}, context }) => {
    const scope = scopeOf(context);
    const text = (v, max) => (typeof v === 'string' ? v.trim() : '').slice(0, max);
    const statement = text(payload.statement, 300);
    const deliverable = text(payload.deliverableIssueKey, 40).toUpperCase();
    const dependents = (Array.isArray(payload.dependentIssueKeys) ? payload.dependentIssueKeys
      : String(payload.dependentIssueKeys ?? '').split(/[\s,;]+/))
      .map((k) => String(k).trim().toUpperCase()).filter(Boolean);
    const criticality = payload.criticality ?? 'normal';
    const ownerId = typeof payload.ownerId === 'string' && payload.ownerId ? payload.ownerId : context.accountId;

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
      capturedBy: context.accountId, capturedAt: now, createdFrom: 'board',
      providerTeam: text(payload.providerTeam, 100) || null, recipientTeam: text(payload.recipientTeam, 100) || null,
      committedDate: payload.committedDate, deliverableIssueKey: deliverable, dependentIssueKeys: dependents,
      ownerId, criticality, risk: 'unknown', lifecycle: 'open', history: [] };
    logEvent(c, 'created', { by: context.accountId, via: payload.fromSuggestion ? 'suggested from a Jira link' : 'board' }, now);

    // Every new commitment starts as "awaiting confirmation", whoever creates it. It is tracked,
    // scored and escalated only once its owner (or a project admin) confirms it, with the Confirm
    // button on the board or the issue panel. Someone else named as owner is @mentioned and asked.
    await putCommitment(c);
    await reevaluate(c.id);
    const asked = ownerId !== context.accountId && (await requestConfirmation(c, context.accountId));
    const canConfirm = ownerId === context.accountId || (await isProjectAdmin(projectKey));
    return { ok: true, id: c.id, confirmed: false, asked, canConfirm, issueTitle: issue.fields.summary,
      message: `Commitment on ${deliverable} created and awaiting confirmation.`
        + (asked ? ' The owner was @mentioned on the issue and asked to confirm it.' : '')
        + (canConfirm ? ' You can confirm it now.' : ' The owner or a project admin confirms it from this page or the issue panel.') };
  }));

  // Confirms a proposed commitment from the board. Same rule as the issue panel.
  resolver.define('confirmCommitment', safe(async ({ payload = {}, context }) => {
    const c = await scopedCommitment(payload.id, scopeOf(context));
    if (!c) return fail('Commitment not found.');
    await confirmCommitmentCore(c, context.accountId);
    return { ok: true };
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
    return { suggestions: await findSuggestions(projectKey, all) };
  }));

  resolver.define('dismissSuggestion', safe(async ({ payload = {}, context }) => {
    const id = String(payload.id ?? '');
    if (!/^[A-Z][A-Z0-9_]+-\d+>[A-Z][A-Z0-9_]+-\d+$/.test(id)) return fail('Not a suggestion id.');
    await dismissSuggestion(scopeOf(context) ?? 'global', id);
    return { ok: true };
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

  // Re-evaluates every commitment in scope instead of waiting for the daily job.
  resolver.define('reevaluateAll', safe(async ({ context }) => {
    const { all } = await load(scopeOf(context));
    const visible = (await redact(all)).filter((c) => !c.restricted).slice(0, MAX_REEVALUATE);
    for (const c of visible) await reevaluate(c.id, undefined, { cascade: false });
    return { ok: true, count: visible.length, capped: all.length > MAX_REEVALUATE };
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
    const keys = [...new Set((payload.keys ?? []).map((k) => String(k).toUpperCase()).filter((k) => ISSUE_KEY.test(k)))].slice(0, 80);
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
    return { tasks, truncated: (payload.keys ?? []).length > 80 };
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
