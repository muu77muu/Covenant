import api, { route } from '@forge/api';
import { randomUUID } from 'node:crypto';
import { addDays } from '../engine/dates.js';
import { putCommitment, putDecision, commitmentsForProject, deleteCommitment, activeDecisions,
  deleteDecision } from '../adapters/store.js';
import { reevaluate } from '../triggers/evaluate.js';

// Creates a small demo scenario in a project so the panel, project page and team map have
// something to show:
//   Auth token service --blocks--> Payment API --blocks--> Mobile payment integration --blocks--> Payment launch
// with two PROPOSED commitments that form a chain across three teams:
//   Platform promises the auth service to Payments (critical, due D+2 but the issue is due D+3)
//   Payments promises the Payment API to Mobile    (high, due D+3 but the issue is due D+4)
// and two PROPOSED decisions. Everything is waiting to be confirmed in the Covenant panel.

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
  if (existing.length) {
    return { error: `demo data already exists (${existing.join(', ')}); use "Clear demo data" first to reload it` };
  }

  // Creates a Task. If the project's create screen lacks Time tracking, retry without the estimate.
  const mk = async (summary, due, estimate) => {
    const fields = { project: { key: projectKey }, issuetype: { name: 'Task' }, summary, duedate: due, labels: [DEMO_LABEL] };
    if (!estimate) return jira(route`/rest/api/3/issue`, 'POST', { fields });
    try { return await jira(route`/rest/api/3/issue`, 'POST', { fields: { ...fields, timetracking: { remainingEstimate: estimate } } }); }
    catch (e) { if (e.status === 400) return jira(route`/rest/api/3/issue`, 'POST', { fields }); throw e; }
  };
  // In POST /issueLink the inwardIssue receives the outward phrase: "A blocks B"
  const blocks = (a, b) => jira(route`/rest/api/3/issueLink`, 'POST',
    { type: { name: 'Blocks' }, inwardIssue: { key: a.key }, outwardIssue: { key: b.key } });

  const auth = await mk('Auth token service', D(3), '2d');
  const pay = await mk('Payment API', D(4), '3d');
  const mob = await mk('Mobile payment integration', D(6), '2d');
  const launch = await mk('Payment launch', D(8));
  await blocks(auth, pay);
  await blocks(pay, mob);
  await blocks(mob, launch);

  const now = new Date().toISOString();
  // A commitment as if captured from a comment on its deliverable.
  const commitment = async ({ issue, statement, providerTeam, recipientTeam, committedDate, dependents, criticality }) => {
    const comment = await jira(route`/rest/api/3/issue/${issue.key}/comment`, 'POST', { body: adf(statement) });
    const c = {
      id: `cmt-${randomUUID()}`, type: 'commitment', projectKey, statement, providerTeam, recipientTeam,
      committedDate, deliverableIssueKey: issue.key, dependentIssueKeys: dependents.map((i) => i.key),
      ownerId: ownerAccountId, confirmation: 'proposed', criticality, risk: 'unknown', lifecycle: 'open',
      sourceRef: { kind: 'comment', issueKey: issue.key, id: String(comment.id) }, capturedAt: now, history: [],
      demo: true,
    };
    await putCommitment(c);
    return c;
  };
  const platform = await commitment({ issue: auth, providerTeam: 'Platform', recipientTeam: 'Payments',
    statement: `Platform will deliver the auth token service to Payments by ${D(2)}.`,
    committedDate: D(2), dependents: [pay], criticality: 'critical' });
  const payments = await commitment({ issue: pay, providerTeam: 'Payments', recipientTeam: 'Mobile',
    statement: `Payments will deliver the Payment API to the Mobile team by ${D(3)}.`,
    committedDate: D(3), dependents: [mob, launch], criticality: 'high' });

  const decision = (statement, rules) => ({
    id: `dec-${randomUUID()}`, type: 'decision', projectKey, statement, rules, status: 'active', revision: 1,
    confirmation: 'proposed', ownerId: ownerAccountId, sourceRef: { kind: 'issue', issueKey: pay.key }, capturedAt: now,
    demo: true,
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

  await reevaluate(platform.id);
  await reevaluate(payments.id);
  return { created: [auth.key, pay.key, mob.key, launch.key], commitmentIds: [platform.id, payments.id],
    decisionIds: decisions.map((d) => d.id) };
}

// Removes the demo: its Jira issues (found by label) and the Covenant records that point at them.
// Also recognises demo data loaded by earlier versions, which had no `demo` flag.
export async function clearDemo(projectKey) {
  const keys = new Set(await findByLabel(projectKey, DEMO_LABEL));
  let commitments = 0;
  let decisions = 0;
  for (const c of await commitmentsForProject(projectKey)) {
    if (c.demo || keys.has(c.deliverableIssueKey)) { await deleteCommitment(c); commitments += 1; }
  }
  for (const d of await activeDecisions(projectKey)) {
    if (d.demo || keys.has(d.sourceRef?.issueKey)) { await deleteDecision(d.id); decisions += 1; }
  }
  const failed = [];
  for (const key of keys) {
    try { await jira(route`/rest/api/3/issue/${key}?${new URLSearchParams({ deleteSubtasks: 'true' })}`, 'DELETE'); }
    catch { failed.push(key); }
  }
  return { deletedIssues: [...keys].filter((k) => !failed.includes(k)), failedIssues: failed, commitments, decisions };
}
