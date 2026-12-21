import api, { route } from '@forge/api';
import { randomUUID } from 'node:crypto';
import { listProjects, commitmentsForProject, getCommitment, putCommitment } from '../adapters/store.js';
import { redact, isProjectAdmin } from '../adapters/permissions.js';
import { reevaluate } from '../triggers/evaluate.js';
import { CRITICALITY } from '../engine/urgency.js';
import { fetchIssue, teamFieldId, teamFromField } from '../adapters/jira.js';
import { requestConfirmation } from '../triggers/notify.js';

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
      commitments.push({ ...lean(c),
        canManage: c.ownerId === context.accountId || (await admin(c.projectKey)) });
    }
    return {
      scope: projectKey ? { kind: 'project', projectKey } : { kind: 'global' },
      me: context.accountId,
      isAdmin: projectKey ? await admin(projectKey) : false,
      projects: [...new Set(commitments.map((c) => c.projectKey))].sort(),
      commitments,
      hidden: all.length - visible.length,
      truncated,
      today: new Date().toISOString().slice(0, 10),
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

    let confirmed = false;
    if (payload.confirmNow) {
      const mayConfirm = ownerId === context.accountId || (await isProjectAdmin(projectKey));
      if (!mayConfirm) return fail('Only the owner or a project administrator can confirm. Untick "Confirm now" to save it as a proposal for the owner.');
      Object.assign(c, { confirmation: 'confirmed', confirmedBy: context.accountId, confirmedAt: now,
        authority: ownerId === context.accountId ? 'owner' : 'delegate' });
      confirmed = true;
    }
    await putCommitment(c);
    await reevaluate(c.id);
    const asked = !confirmed && ownerId !== context.accountId && (await requestConfirmation(c, context.accountId));
    return { ok: true, id: c.id, confirmed, asked, issueTitle: issue.fields.summary,
      message: confirmed
        ? `Commitment on ${deliverable} created and confirmed. It is now tracked and scored.`
        : `Commitment on ${deliverable} saved as a proposal.${asked ? ' The owner was @mentioned on the issue and asked to confirm it.' : ' The owner or a project admin confirms it from this page or the issue panel.'}` };
  }));

  // Confirms a proposed commitment from the board. Same rule as the issue panel.
  resolver.define('confirmCommitment', safe(async ({ payload = {}, context }) => {
    const c = await scopedCommitment(payload.id, scopeOf(context));
    if (!c) return fail('Commitment not found.');
    if (c.confirmation === 'confirmed') return { ok: true };
    const mayConfirm = c.ownerId === context.accountId || (await isProjectAdmin(c.projectKey));
    if (!mayConfirm) return fail('Only the owner or a project administrator can confirm this commitment.');
    Object.assign(c, { confirmation: 'confirmed', confirmedBy: context.accountId, confirmedAt: new Date().toISOString(),
      authority: c.ownerId === context.accountId ? 'owner' : 'delegate' });
    await putCommitment(c);
    await reevaluate(c.id);
    return { ok: true };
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

async function searchIssues(jql, max) {
  const teamField = await teamFieldId();
  const fields = ['summary', 'duedate', 'status', 'assignee', 'project', 'timeestimate', 'labels', 'resolutiondate', 'issuelinks', ...(teamField ? [teamField] : [])].join(',');
  const res = await api.asUser().requestJira(route`/rest/api/3/search/jql?${new URLSearchParams({ jql, fields, maxResults: String(max) })}`);
  if (!res.ok) return [];
  return ((await res.json()).issues ?? []).map(({ key, fields: f }) => ({
    key, summary: f.summary, dueDate: f.duedate ?? null, status: f.status?.name ?? null, projectKey: f.project?.key,
    remainingDays: f.timeestimate != null ? Math.ceil(f.timeestimate / 3600 / 8) : null,
    assignee: f.assignee ? { accountId: f.assignee.accountId, displayName: f.assignee.displayName } : null,
    team: teamField ? teamFromField(f[teamField])?.name ?? null : null,
    labels: f.labels ?? [], resolved: Boolean(f.resolutiondate),
    // "Blocks" link: when this issue holds outwardIssue X, this issue blocks X
    blocks: (f.issuelinks ?? []).filter((l) => l.type?.name === 'Blocks' && l.outwardIssue).map((l) => l.outwardIssue.key),
  }));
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
