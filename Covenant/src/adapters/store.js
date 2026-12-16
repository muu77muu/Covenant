import { kvs, WhereConditions } from '@forge/kvs';

export const putCommitment = async (c) => {
  await kvs.entity('commitment').set(c.id, {
    projectKey: c.projectKey, risk: c.risk, confirmation: c.confirmation,
    lifecycle: c.lifecycle, criticality: c.criticality,
    committedDate: c.committedDate, doc: c,
  });
  for (const key of [c.deliverableIssueKey, ...c.dependentIssueKeys]) {
    await kvs.entity('issueref').set(`${key}:${c.id}`, { issueKey: key, recordId: c.id, recordType: 'commitment' });
  }
};

export const getCommitment = async (id) => (await kvs.entity('commitment').get(id))?.doc;

export const recordsForIssue = async (issueKey) => {
  const { results } = await kvs.entity('issueref').query()
    .index('by-issue', { partition: [issueKey] }).limit(100).getMany();
  return results.map((r) => r.value);
};

export const commitmentsByRisk = async (projectKey, risk, cursor) => {
  let q = kvs.entity('commitment').query()
    .index('by-project-risk', { partition: [projectKey] })
    .where(WhereConditions.equalTo(risk)).limit(100);
  if (cursor) q = q.cursor(cursor);
  return q.getMany();   // { results, nextCursor }
};