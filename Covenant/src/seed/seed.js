import api, { route } from '@forge/api';
import { randomUUID } from 'node:crypto';
import { addDays } from '../engine/dates.js';
import { putCommitment, putDecision, commitmentsForProject, deleteCommitment, activeDecisions,
  deleteDecision } from '../adapters/store.js';
import { reevaluate } from '../triggers/evaluate.js';

// Creates a realistic demo scenario in a project so the panel, project page and team map show
// something meaningful straight away:
//
//   Auth token service --blocks--> Payment API --blocks--> Mobile payment integration --blocks--> Payment launch
//
//   Platform -> Payments  CONFIRMED, critical: auth service promised for D+2, but a security-review fix
//                          moved the issue's due date to D+3 (explained in a comment on the issue)
//   Payments -> Mobile    CONFIRMED, high: Payment API promised for D+3; the issue is due D+4 because it
//                          waits on the auth service (3 days of work left)
//   Mobile   -> Marketing PROPOSED: payment screens for launch assets by D+7, waiting to be confirmed
//
// plus two CONFIRMED decisions (security review before customer release; mocks internal only), so
// the agent's recovery checks work immediately. Every record is marked `demo: true`.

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

  // Creates a Task with a description. If the project's create screen lacks Time tracking, retry
  // without the estimate.
  const mk = async (summary, due, estimate, description) => {
    const fields = { project: { key: projectKey }, issuetype: { name: 'Task' }, summary, duedate: due,
      labels: [DEMO_LABEL], description: adf(description) };
    if (!estimate) return jira(route`/rest/api/3/issue`, 'POST', { fields });
    try { return await jira(route`/rest/api/3/issue`, 'POST', { fields: { ...fields, timetracking: { remainingEstimate: estimate } } }); }
    catch (e) { if (e.status === 400) return jira(route`/rest/api/3/issue`, 'POST', { fields }); throw e; }
  };
  // In POST /issueLink the inwardIssue receives the outward phrase: "A blocks B"
  const blocks = (a, b) => jira(route`/rest/api/3/issueLink`, 'POST',
    { type: { name: 'Blocks' }, inwardIssue: { key: a.key }, outwardIssue: { key: b.key } });
  const comment = (issue, text) => jira(route`/rest/api/3/issue/${issue.key}/comment`, 'POST', { body: adf(text) });

  const auth = await mk('Auth token service', D(3), '2d',
    'Platform team. OAuth client-credentials tokens and token refresh for internal services. '
    + 'Payments needs it before the Payment API can authenticate calls.');
  const pay = await mk('Payment API', D(4), '3d',
    'Payments team. Charge, refund and webhook endpoints. Mobile integrates against it; '
    + 'it cannot be finished until the auth token service is available.');
  const mob = await mk('Mobile payment integration', D(6), '2d',
    'Mobile team. In-app checkout using the Payment API, plus the payment screens Marketing uses for launch assets.');
  const launch = await mk('Payment launch', D(8), null,
    'Customer launch of in-app payments. Needs the mobile integration and a completed security review.');
  await blocks(auth, pay);
  await blocks(pay, mob);
  await blocks(mob, launch);

  // The evidence behind the risk: why the auth service slipped.
  await comment(auth, `Heads-up from Platform: security review found that token signing must use the new key `
    + `service, so we moved this to ${D(3)}. That is one day after what we promised Payments (${D(2)}).`);

  const now = new Date().toISOString();
  // A commitment as if captured from a comment on its deliverable and confirmed by its owner.
  const commitment = async ({ issue, statement, providerTeam, recipientTeam, committedDate, dependents,
    criticality, confirmed }) => {
    const source = await comment(issue, statement);
    const c = {
      id: `cmt-${randomUUID()}`, type: 'commitment', projectKey, statement, providerTeam, recipientTeam,
      committedDate, deliverableIssueKey: issue.key, dependentIssueKeys: dependents.map((i) => i.key),
      ownerId: ownerAccountId, criticality, risk: 'unknown', lifecycle: 'open',
      sourceRef: { kind: 'comment', issueKey: issue.key, id: String(source.id) }, capturedAt: now, history: [],
      demo: true,
      ...(confirmed
        ? { confirmation: 'confirmed', confirmedBy: ownerAccountId, confirmedAt: now, authority: 'owner' }
        : { confirmation: 'proposed' }),
    };
    await putCommitment(c);
    return c;
  };
  const platform = await commitment({ issue: auth, providerTeam: 'Platform', recipientTeam: 'Payments',
    statement: `Agreed in the integration sync: Platform will deliver the auth token service to Payments by ${D(2)}, `
      + 'so Payments can authenticate the Payment API.',
    committedDate: D(2), dependents: [pay], criticality: 'critical', confirmed: true });
  const payments = await commitment({ issue: pay, providerTeam: 'Payments', recipientTeam: 'Mobile',
    statement: `Payments will deliver the Payment API (charge, refund, webhooks) to the Mobile team by ${D(3)} `
      + 'so Mobile can start the in-app checkout.',
    committedDate: D(3), dependents: [mob, launch], criticality: 'high', confirmed: true });
  const mobile = await commitment({ issue: mob, providerTeam: 'Mobile', recipientTeam: 'Marketing',
    statement: `Mobile will have the payment screens ready for Marketing's launch assets by ${D(7)}.`,
    committedDate: D(7), dependents: [launch], criticality: 'normal', confirmed: false });

  const decision = (statement, rules) => ({
    id: `dec-${randomUUID()}`, type: 'decision', projectKey, statement, rules, status: 'active', revision: 1,
    confirmation: 'confirmed', confirmedBy: ownerAccountId, confirmedAt: now, authority: 'owner',
    ownerId: ownerAccountId, sourceRef: { kind: 'issue', issueKey: pay.key }, capturedAt: now, demo: true,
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

  // Upstream first, so Payments sees Platform's risk when it is scored.
  for (const c of [platform, payments, mobile]) await reevaluate(c.id, today, { cascade: false });
  return { created: [auth.key, pay.key, mob.key, launch.key],
    commitmentIds: [platform.id, payments.id, mobile.id], decisionIds: decisions.map((d) => d.id) };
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
