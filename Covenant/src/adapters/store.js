import { kvs, WhereConditions } from '@forge/kvs';
import { publishCommitment, unpublishCommitments } from './graphConnector.js';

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
  // issueref rows let issue events and the issue panel find the commitments that touch an issue:
  //   'commitment'        - the deliverable and the issues named as dependent on it
  //   'commitment-impact' - issues further downstream that the risk engine found late through Blocks
  //                         links. They let a change to a downstream issue re-evaluate this commitment,
  //                         and let a commitment find the commitments upstream of it (chains).
  const direct = new Set([c.deliverableIssueKey, ...(c.dependentIssueKeys ?? [])]);
  const impact = new Set((c.impact ?? []).map((i) => i.issueKey).filter((k) => k && !direct.has(k)));
  for (const key of direct) {
    await kvs.entity('issueref').set(`${key}:${c.id}`, { issueKey: key, recordId: c.id, recordType: 'commitment' });
  }
  for (const key of impact) {
    await kvs.entity('issueref').set(`${key}:${c.id}`, { issueKey: key, recordId: c.id, recordType: 'commitment-impact' });
  }
  // Remove impact rows for issues that are no longer downstream (keys indexed on the previous save).
  for (const key of c.indexedImpactKeys ?? []) {
    if (!impact.has(key) && !direct.has(key)) await kvs.entity('issueref').delete(`${key}:${c.id}`);
  }
  const indexedImpactKeys = [...impact];
  await kvs.entity('commitment').set(c.id, {
    projectKey: c.projectKey, risk: c.risk ?? 'unknown', confirmation: c.confirmation ?? 'proposed',
    lifecycle: c.lifecycle ?? 'open', criticality: c.criticality ?? 'normal',
    committedDate: c.committedDate ?? '', doc: { ...c, indexedImpactKeys },
  });
  c.indexedImpactKeys = indexedImpactKeys;
  await rememberProject(c.projectKey);
  // Keep the promise's copy in Teamwork Graph up to date (does nothing until an admin connects the
  // Covenant connector, and nothing when no searchable detail changed). Never throws.
  await publishCommitment(c);
};

export const getCommitment = async (id) => (await kvs.entity('commitment').get(id))?.doc;

// Deletes a commitment, its issue index rows and its recovery proposals (used to clear demo data).
export const deleteCommitment = async (c) => {
  for (const key of new Set([c.deliverableIssueKey, ...(c.dependentIssueKeys ?? []), ...(c.indexedImpactKeys ?? [])])) {
    await kvs.entity('issueref').delete(`${key}:${c.id}`);
  }
  for (const iv of await interventionsForCommitment(c.id)) await kvs.entity('intervention').delete(iv.id);
  await kvs.entity('commitment').delete(c.id);
  await unpublishCommitments([c.id]);
};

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

export const deleteDecision = async (id) => { await kvs.entity('decision').delete(id); };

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

// ---------- small per-scope settings (plain KVS keys) ----------
// scope: a project key, or 'global' for the team dependencies page.

// Suggested promises someone dismissed ("A-1>A-2" link ids), so they are not suggested again.
const dismissedKey = (scope) => `covenant:dismissed:${scope}`;
export const dismissedSuggestions = async (scope) => (await kvs.get(dismissedKey(scope))) ?? [];
export async function dismissSuggestion(scope, id) {
  const list = await dismissedSuggestions(scope);
  if (!list.includes(id)) await kvs.set(dismissedKey(scope), [...list, id].slice(-500));
}

// Loops (circular dependencies) someone acknowledged: { [loopId]: { by, at, note } }. A loop stays
// listed under Needs attention, but shows who is handling it.
const LOOP_ACKS_KEY = 'covenant:loop-acks';
export const loopAcks = async () => (await kvs.get(LOOP_ACKS_KEY)) ?? {};
export async function acknowledgeLoop(loopId, ack) {
  const all = await loopAcks();
  if (ack) all[loopId] = ack; else delete all[loopId];
  // Keep the newest 200 so the value stays small.
  const kept = Object.fromEntries(Object.entries(all).sort((a, b) => String(b[1].at).localeCompare(String(a[1].at))).slice(0, 200));
  await kvs.set(LOOP_ACKS_KEY, kept);
}
