import { kvs, WhereConditions } from '@forge/kvs';

// All persistence goes through this module so the rest of the app never touches Forge storage directly.
// Each custom entity stores a few indexed attributes plus the full record in `doc`.

const PROJECTS_KEY = 'covenant:projects'; // plain KVS key: list of project keys that hold commitments (used by the daily job)

// Reads every page of an entity query and returns the stored values.
async function collect(query) {
  const out = [];
  let cursor;
  do {
    const page = await (cursor ? query.cursor(cursor) : query).getMany();
    out.push(...page.results);
    cursor = page.nextCursor;
  } while (cursor);
  return out;
}

async function rememberProject(projectKey) {
  const projects = (await kvs.get(PROJECTS_KEY)) ?? [];
  if (!projects.includes(projectKey)) await kvs.set(PROJECTS_KEY, [...projects, projectKey]);
}

// ---------- commitments ----------

export const putCommitment = async (c) => {
  await kvs.entity('commitment').set(c.id, {
    projectKey: c.projectKey, risk: c.risk ?? 'unknown', confirmation: c.confirmation ?? 'proposed',
    lifecycle: c.lifecycle ?? 'open', criticality: c.criticality ?? 'normal',
    committedDate: c.committedDate ?? '', doc: c,
  });
  // issueref rows let issue events and the issue panel find the commitments that touch an issue
  for (const key of [c.deliverableIssueKey, ...(c.dependentIssueKeys ?? [])]) {
    await kvs.entity('issueref').set(`${key}:${c.id}`, { issueKey: key, recordId: c.id, recordType: 'commitment' });
  }
  await rememberProject(c.projectKey);
};

export const getCommitment = async (id) => (await kvs.entity('commitment').get(id))?.doc;

export const recordsForIssue = async (issueKey) => {
  const rows = await collect(kvs.entity('issueref').query()
    .index('by-issue', { partition: [issueKey] }).limit(100));
  return rows.map((r) => r.value);
};

export const commitmentsByRisk = async (projectKey, risk, cursor) => {
  let q = kvs.entity('commitment').query()
    .index('by-project-risk', { partition: [projectKey] })
    .where(WhereConditions.equalTo(risk)).limit(100);
  if (cursor) q = q.cursor(cursor);
  return q.getMany();   // { results, nextCursor }
};

// Every commitment in a project, whatever its risk state (used by the project inbox).
export const commitmentsForProject = async (projectKey) => {
  const rows = await collect(kvs.entity('commitment').query()
    .index('by-project-risk', { partition: [projectKey] }).limit(100));
  return rows.map((r) => r.value.doc);
};

export const listProjects = async () => (await kvs.get(PROJECTS_KEY)) ?? [];

// ---------- decisions ----------

export const putDecision = async (d) => {
  await kvs.entity('decision').set(d.id, { projectKey: d.projectKey, status: d.status, doc: d });
};

export const getDecision = async (id) => (await kvs.entity('decision').get(id))?.doc;

// Active decisions, confirmed or not. The rules engine itself ignores unconfirmed ones,
// but the panel needs to show them so someone can confirm them.
export const activeDecisions = async (projectKey) => {
  const rows = await collect(kvs.entity('decision').query()
    .index('by-project-status', { partition: [projectKey] })
    .where(WhereConditions.equalTo('active')).limit(100));
  return rows.map((r) => r.value.doc);
};

// ---------- interventions (recovery proposals) ----------

export const putIntervention = async (iv) => {
  await kvs.entity('intervention').set(iv.id, { commitmentId: iv.commitmentId, status: iv.status, doc: iv });
};

export const getIntervention = async (id) => (await kvs.entity('intervention').get(id))?.doc;

export const interventionsForCommitment = async (commitmentId) => {
  const rows = await collect(kvs.entity('intervention').query()
    .index('by-commitment', { partition: [commitmentId] }).limit(100));
  return rows.map((r) => r.value.doc);
};

// ---------- approvals ----------
// The execution id is the entity key, so lookup is a direct get rather than an index query.

export const putApproval = async (a) => {
  await kvs.entity('approval').set(a.executionId, { executionId: a.executionId, doc: a });
};

export const getApprovalByExecutionId = async (executionId) =>
  (await kvs.entity('approval').get(executionId))?.doc;
