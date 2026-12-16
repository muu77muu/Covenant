import api, { route } from '@forge/api';
import { randomUUID } from 'node:crypto';
import { addDays } from '../engine/dates.js';
import { putCommitment, putDecision } from '../adapters/store.js';
import { reevaluate } from '../triggers/evaluate.js';

// Creates a small demo scenario in a project so the panel and inbox have something to show:
//   Payment API  --blocks-->  Mobile payment integration  --blocks-->  Payment launch
// plus a PROPOSED commitment on "Payment API" and two PROPOSED decisions, ready to be confirmed.

const DEMO_LABEL = 'covenant-demo';

async function jira(path, method = 'GET', body) {
  const res = await api.asApp().requestJira(path, {
    method, headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const err = new Error(`${method} failed (${res.status}): ${await res.text()}`);
    err.status = res.status;
    throw err;
  }
  return res.status === 204 ? null : res.json().catch(() => null);
}

async function findByLabel(projectKey, label) {
  const jql = `project = "${projectKey}" AND labels = "${label}"`;
  const r = await jira(route`/rest/api/3/search/jql?${new URLSearchParams({ jql, fields: 'key', maxResults: '50' })}`);
  return (r?.issues ?? []).map((i) => i.key);
}

const adf = (text) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

export async function seed(projectKey, ownerAccountId, today = new Date().toISOString().slice(0, 10)) {
  const D = (n) => addDays(today, n);
  const existing = await findByLabel(projectKey, DEMO_LABEL);
  if (existing.length) return { error: `demo data already exists (${existing.join(', ')}); delete those issues to reseed` };

  // Creates a Task. If the project's create screen lacks Time tracking, retry without the estimate.
  const mk = async (summary, due, estimate) => {
    const fields = { project: { key: projectKey }, issuetype: { name: 'Task' }, summary, duedate: due, labels: [DEMO_LABEL] };
    if (!estimate) return jira(route`/rest/api/3/issue`, 'POST', { fields });
    try { return await jira(route`/rest/api/3/issue`, 'POST', { fields: { ...fields, timetracking: { remainingEstimate: estimate } } }); }
    catch (e) { if (e.status === 400) return jira(route`/rest/api/3/issue`, 'POST', { fields }); throw e; }
  };
  const pay = await mk('Payment API', D(4), '3d');
  const mob = await mk('Mobile payment integration', D(6), '2d');
  const launch = await mk('Payment launch', D(8));
  // In POST /issueLink the inwardIssue receives the outward phrase: "Payment API blocks Mobile ..."
  await jira(route`/rest/api/3/issueLink`, 'POST', { type: { name: 'Blocks' }, inwardIssue: { key: pay.key }, outwardIssue: { key: mob.key } });
  await jira(route`/rest/api/3/issueLink`, 'POST', { type: { name: 'Blocks' }, inwardIssue: { key: mob.key }, outwardIssue: { key: launch.key } });

  // The source comment the commitment was "captured" from
  const statement = `Payments will deliver the Payment API to the Mobile team by ${D(3)}.`;
  const comment = await jira(route`/rest/api/3/issue/${pay.key}/comment`, 'POST', { body: adf(statement) });
  const now = new Date().toISOString();

  const commitment = {
    id: `cmt-${randomUUID()}`, type: 'commitment', projectKey, statement, recipientTeam: 'Mobile',
    committedDate: D(3), deliverableIssueKey: pay.key, dependentIssueKeys: [mob.key, launch.key],
    ownerId: ownerAccountId, confirmation: 'proposed', criticality: 'high', risk: 'unknown', lifecycle: 'open',
    sourceRef: { kind: 'comment', issueKey: pay.key, id: String(comment.id) }, capturedAt: now, history: [],
  };
  await putCommitment(commitment);

  const decision = (statement, rules) => ({
    id: `dec-${randomUUID()}`, type: 'decision', projectKey, statement, rules, status: 'active', revision: 1,
    confirmation: 'proposed', ownerId: ownerAccountId, sourceRef: { kind: 'issue', issueKey: pay.key }, capturedAt: now,
  });
  const decisions = [
    decision('Payments changes reach customers only after security review is approved.', [{
      ruleId: 'r1', effect: 'REQUIRE', actionType: 'CUSTOMER_RELEASE', scope: { component: 'payments' },
      condition: { field: 'securityReviewStatus', op: 'EQUALS', value: 'APPROVED' } }]),
    decision('Mock payment endpoints may be used for internal integration only.', [{
      ruleId: 'r1', effect: 'ALLOW_IF', actionType: 'USE_MOCK_ENDPOINTS', scope: { component: 'payments' },
      condition: { field: 'audience', op: 'EQUALS', value: 'internal' } }]),
  ];
  for (const d of decisions) await putDecision(d);

  await reevaluate(commitment.id);
  return { created: [pay.key, mob.key, launch.key], commitmentId: commitment.id, decisionIds: decisions.map((d) => d.id) };
}
