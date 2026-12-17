import api, { route } from '@forge/api';
import { randomUUID } from 'node:crypto';
import { listProjects, commitmentsForProject, getCommitment, putCommitment } from '../adapters/store.js';
import { redact, isProjectAdmin } from '../adapters/permissions.js';
import { reevaluate } from '../triggers/evaluate.js';
import { CRITICALITY } from '../engine/urgency.js';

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
    return { ok: true, id: c.id, confirmed, issueTitle: issue.fields.summary,
      message: confirmed
        ? `Commitment on ${deliverable} created and confirmed. It is now tracked and scored.`
        : `Commitment on ${deliverable} saved as a proposal. The owner or a project admin confirms it from this page or the issue panel.` };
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
}
