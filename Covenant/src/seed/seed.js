import api, { route } from '@forge/api';
import { randomUUID } from 'node:crypto';
import { addDays } from '../engine/dates.js';
import { putCommitment, putDecision, commitmentsForProject, deleteCommitment, activeDecisions,
  deleteDecision } from '../adapters/store.js';
import { reevaluate } from '../triggers/evaluate.js';
import { teamSlug } from '../engine/teams.js';

// Demo scenario: "Checkout v2" for an Acme Retail pilot, two weeks out.
//
// 20 Jira tasks across eight internal teams (Security, Platform, Payments, Data, Mobile, Web, SRE,
// QA, Compliance, Marketing, Support, Customer Success, Program) and five outside parties (a payment
// vendor, a partner bank, a pen-test firm, the app store and the customer), linked with Blocks links,
// and 16 commitments between them. The scenario is a realistic slow-motion crisis:
//
//   * Security promised KMS signing keys yesterday and missed it (BREACHED). The key-service task
//     is still open, so the auth token service, and everything behind it, slips.
//   * The payment vendor's sandbox access is two days late (vendor comment on the issue).
//   * Platform's critical promise to Payments is AT RISK; Payments' promises to Mobile and Web
//     (two parallel arrows Payments -> Mobile) are AT RISK because they depend on it.
//   * The pen-test firm's promise is still a PROPOSAL (procurement has not signed).
//   * Compliance's PCI sign-off and the customer pilot are CRITICAL and sit at the end of the chain.
//
// Loading creates many records, and a UI call may run for at most 25 seconds, so the page calls
// seed() in steps: 'issues' -> 'commitments' -> 'evaluate' (in batches). Every record is marked
// `demo: true` and every issue carries the label covenant-demo.

const DEMO_LABEL = 'covenant-demo';
const EVALUATE_BATCH = 3;

// ---------- the scenario ----------

// id: local name; due: days from today; est: remaining estimate; blocks: ids this task blocks
const TASKS = [
  { id: 'vendor', team: 'PayGate (vendor)', summary: 'PayGate API v3 sandbox access', due: 3,
    blocks: ['payapi'], text: 'External: PayGate, our payment processor, must open API v3 sandbox access before Payments can integrate charges and refunds.' },
  { id: 'kms', team: 'Security', summary: 'Key management service migration', due: 2, est: '1d',
    blocks: ['auth'], text: 'Security team. Move token-signing keys to the new key management service (HSM backed). Required by the security review.' },
  { id: 'auth', team: 'Platform', summary: 'Auth token service', due: 3, est: '2d',
    blocks: ['payapi'], text: 'Platform team. OAuth client-credentials tokens and refresh for internal services. Payments needs it to authenticate the Payment API.' },
  { id: 'payapi', team: 'Payments', summary: 'Payment API v2 (charge, refund)', due: 5, est: '3d',
    blocks: ['webhook', 'fraud', 'mobile', 'web', 'load'], text: 'Payments team. Charge and refund endpoints on PayGate v3. Mobile, Web, Data and SRE all build on it.' },
  { id: 'webhook', team: 'Payments', summary: 'Webhook ingestion and idempotency', due: 6, est: '2d',
    blocks: ['ledger', 'mobile'], text: 'Payments team. Receive PayGate webhooks exactly once and publish order-status events.' },
  { id: 'fraud', team: 'Data', summary: 'Fraud scoring integration', due: 7, est: '2d',
    blocks: ['regression'], text: 'Data team. Score each charge before capture; required for the pilot risk limits.' },
  { id: 'ledger', team: 'Data', summary: 'Ledger reconciliation job', due: 9, est: '2d',
    blocks: ['pci'], text: 'Data team. Daily reconciliation of PayGate settlements against our ledger, in the bank-approved file format.' },
  { id: 'mobile', team: 'Mobile', summary: 'Mobile checkout UI', due: 8, est: '3d',
    blocks: ['pentest', 'appstore', 'regression', 'campaign'], text: 'Mobile team. In-app checkout on iOS and Android using the Payment API and order-status events.' },
  { id: 'web', team: 'Web', summary: 'Web checkout UI', due: 8, est: '2d',
    blocks: ['pentest', 'regression', 'campaign'], text: 'Web team. Browser checkout using the Payment API.' },
  { id: 'load', team: 'SRE', summary: 'Load test at 3x peak traffic', due: 9, est: '1d',
    blocks: ['regression'], text: 'SRE team. Prove the payment path holds 3x holiday peak before the pilot.' },
  { id: 'segment', team: 'SRE', summary: 'PCI network segmentation in production', due: 6, est: '2d',
    blocks: ['pci'], text: 'SRE team. Isolate the cardholder-data environment; a PCI DSS prerequisite.' },
  { id: 'pentest', team: 'Redline Security (pen-test firm)', summary: 'External penetration test', due: 11, est: '2d',
    blocks: ['pci'], text: 'External: Redline Security tests the mobile and web checkout. Their report is evidence for PCI sign-off.' },
  { id: 'pci', team: 'Compliance', summary: 'PCI DSS compliance sign-off', due: 12, est: '1d',
    blocks: ['gonogo', 'pilot'], text: 'Legal and Compliance. Sign-off needs network segmentation, the pen-test report and reconciliation evidence.' },
  { id: 'bank', team: 'Northwind Bank (partner)', summary: 'Settlement file format approval', due: 4,
    blocks: ['ledger'], text: 'External: Northwind Bank must approve our settlement file format before reconciliation can be built against it.' },
  { id: 'appstore', team: 'Mobile', summary: 'App store submission and review', due: 12, est: '1d',
    blocks: ['pilot'], text: 'Mobile team, with the app store review (external). Review usually takes 1 to 2 days.' },
  { id: 'regression', team: 'QA', summary: 'End-to-end regression suite', due: 11, est: '2d',
    blocks: ['runbook', 'gonogo'], text: 'QA team. Full payment-path regression on mobile and web, including fraud and load results.' },
  { id: 'pilot', team: 'Customer Success', summary: 'Pilot rollout to Acme Retail', due: 14, est: '1d',
    blocks: [], text: 'Customer Success. Turn on Checkout v2 for Acme Retail stores before their holiday campaign.' },
  { id: 'campaign', team: 'Marketing', summary: 'Launch campaign assets', due: 13, est: '2d',
    blocks: [], text: 'Marketing. Screenshots and videos of the new checkout for the Acme Retail launch.' },
  { id: 'runbook', team: 'Support', summary: 'Support runbook and agent training', due: 13, est: '1d',
    blocks: [], text: 'Customer Support. Runbook for payment failures and refunds; train the pilot support agents.' },
  { id: 'gonogo', team: 'Program management', summary: 'Go/no-go review', due: 13,
    blocks: ['pilot'], text: 'Program management. Decide go or no-go for the pilot with QA, Compliance and Customer Success.' },
];

// The evidence behind the risks: comments as the teams and outside parties would write them.
const EVIDENCE = [
  ['kms', (D) => `Security: the KMS migration is blocked on an HSM firmware upgrade. Signing keys will not be ready before ${D(2)}, `
    + `so the date we gave Platform (${D(-1)}) is missed.`],
  ['auth', (D) => `Platform: the security review requires token signing through the new key service, so this moved to ${D(3)}. `
    + `That is one day after what we promised Payments (${D(2)}).`],
  ['vendor', (D) => `From the PayGate partner manager: API v3 sandbox access is held by our own compliance review. `
    + `Expected ${D(3)}, not ${D(1)} as promised.`],
  ['bank', (D) => `Northwind Bank confirmed they will review our settlement file sample on ${D(3)}.`],
  ['pentest', (D) => `Redline Security: the statement of work is still awaiting procurement signature. The test window `
    + `${D(9)} to ${D(11)} is provisional until it is signed.`],
  ['pilot', (D) => `Acme Retail expects the pilot live on ${D(14)} for their holiday campaign. If we miss it, `
    + 'they postpone the pilot to next quarter.'],
];

// on: deliverable task; waits: dependent tasks; date: committed date (days from today)
const COMMITMENTS = [
  { on: 'kms', from: 'Security', to: 'Platform', date: -1, waits: ['auth'], crit: 'high', confirmed: true,
    text: (D) => `Security will have KMS signing keys available for the auth token service by ${D(-1)}.` },
  { on: 'vendor', from: 'PayGate (vendor)', to: 'Payments', date: 1, waits: ['payapi'], crit: 'high', confirmed: true,
    text: (D) => `PayGate will open API v3 sandbox access for our Payments team by ${D(1)} (per the integration contract).` },
  { on: 'auth', from: 'Platform', to: 'Payments', date: 2, waits: ['payapi'], crit: 'critical', confirmed: true,
    text: (D) => `Platform will deliver the auth token service to Payments by ${D(2)}, so the Payment API can authenticate calls.` },
  { on: 'bank', from: 'Northwind Bank (partner)', to: 'Data', date: 4, waits: ['ledger'], crit: 'normal', confirmed: true,
    text: (D) => `Northwind Bank will approve the settlement file format by ${D(4)}.` },
  { on: 'payapi', from: 'Payments', to: 'Mobile', date: 4, waits: ['mobile'], crit: 'high', confirmed: true,
    text: (D) => `Payments will deliver Payment API v2 (charge, refund) to Mobile by ${D(4)}.` },
  { on: 'payapi', from: 'Payments', to: 'Web', date: 4, waits: ['web'], crit: 'high', confirmed: true,
    text: (D) => `Payments will deliver Payment API v2 (charge, refund) to Web by ${D(4)}.` },
  { on: 'webhook', from: 'Payments', to: 'Mobile', date: 6, waits: ['mobile'], crit: 'normal', confirmed: true,
    text: (D) => `Payments will publish order-status events from PayGate webhooks for the Mobile app by ${D(6)}.` },
  { on: 'segment', from: 'SRE', to: 'Compliance', date: 6, waits: ['pci'], crit: 'high', confirmed: true,
    text: (D) => `SRE will finish PCI network segmentation in production by ${D(6)}.` },
  { on: 'mobile', from: 'Mobile', to: 'Marketing', date: 9, waits: ['campaign'], crit: 'normal', confirmed: false,
    text: (D) => `Mobile will have the checkout screens ready for Marketing's launch assets by ${D(9)}.` },
  { on: 'web', from: 'Web', to: 'Marketing', date: 9, waits: ['campaign'], crit: 'normal', confirmed: true,
    text: (D) => `Web will have the checkout screens ready for Marketing's launch assets by ${D(9)}.` },
  { on: 'ledger', from: 'Data', to: 'Finance', date: 9, waits: [], crit: 'normal', confirmed: false,
    text: (D) => `Data will run daily ledger reconciliation for Finance from ${D(9)}.` },
  { on: 'pentest', from: 'Redline Security (pen-test firm)', to: 'Compliance', date: 11, waits: ['pci'], crit: 'high', confirmed: false,
    text: (D) => `Redline Security will deliver the penetration test report to Compliance by ${D(11)}.` },
  { on: 'regression', from: 'QA', to: 'Program management', date: 11, waits: ['gonogo'], crit: 'high', confirmed: true,
    text: (D) => `QA will sign off the end-to-end regression suite for the go/no-go review by ${D(11)}.` },
  { on: 'appstore', from: 'Mobile', to: 'Customer Success', date: 12, waits: ['pilot'], crit: 'high', confirmed: true,
    text: (D) => `Mobile will have the app approved in the app store by ${D(12)} for the pilot.` },
  { on: 'pci', from: 'Compliance', to: 'Customer Success', date: 12, waits: ['pilot'], crit: 'critical', confirmed: true,
    text: (D) => `Compliance will give PCI DSS sign-off by ${D(12)}, so the pilot can take real payments.` },
  { on: 'pilot', from: 'Customer Success', to: 'Acme Retail (customer)', date: 14, waits: [], crit: 'critical', confirmed: true,
    text: (D) => `We will have Checkout v2 live in Acme Retail's pilot stores by ${D(14)}, before their holiday campaign.` },
];

// ---------- Jira helpers (as the app; seeding is limited to project administrators) ----------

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

// Demo issues in the project, as { key, summary }.
async function demoIssues(projectKey) {
  const jql = `project = "${projectKey}" AND labels = "${DEMO_LABEL}"`;
  const r = await jira(route`/rest/api/3/search/jql?${new URLSearchParams({ jql, fields: 'summary', maxResults: '100' })}`);
  return (r?.issues ?? []).map((i) => ({ key: i.key, summary: i.fields?.summary }));
}

const adf = (text) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

// Runs async jobs a few at a time: fast enough for the 25-second limit, gentle on rate limits.
async function inBatches(items, size, fn) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  return out;
}

// ---------- steps ----------

// seed(projectKey, ownerAccountId, { step, offset }) -> { step, done, next?, offset?, ... }
export async function seed(projectKey, ownerAccountId, { step = 'issues', offset = 0, carry } = {}, today = new Date().toISOString().slice(0, 10)) {
  const D = (n) => addDays(today, n);
  if (step === 'issues') return seedIssues(projectKey, D);
  if (step === 'commitments') return seedCommitments(projectKey, ownerAccountId, D, carry);
  if (step === 'evaluate') return seedEvaluate(projectKey, today, offset);
  throw new Error(`unknown seed step ${step}`);
}

// Step 1: the 20 tasks, their Blocks links and the evidence comments.
async function seedIssues(projectKey, D) {
  const existing = await demoIssues(projectKey);
  if (existing.length) {
    return { error: `Demo data already exists (${existing.length} issues); use "Clear demo data" first to reload it.` };
  }
  // Creates a Task. If the project's create screen lacks Time tracking, Jira rejects the estimate
  // with 400: the task is created without it, and later tasks skip the estimate straight away.
  let withEstimate = true;
  const create = async (t) => {
    const fields = { project: { key: projectKey }, issuetype: { name: 'Task' }, summary: t.summary, duedate: D(t.due),
      // team-<name> label: how the board knows which team owns a task when Jira's Team field is not used
      labels: [DEMO_LABEL, `team-${teamSlug(t.team)}`], description: adf(`${t.text} Owning team: ${t.team}.`) };
    if (!t.est || !withEstimate) return jira(route`/rest/api/3/issue`, 'POST', { fields });
    try { return await jira(route`/rest/api/3/issue`, 'POST', { fields: { ...fields, timetracking: { remainingEstimate: t.est } } }); }
    catch (e) {
      if (e.status !== 400) throw e;
      withEstimate = false;
      return jira(route`/rest/api/3/issue`, 'POST', { fields });
    }
  };
  // One task with an estimate goes first, alone, to learn whether estimates are accepted; the rest
  // are created five at a time, which keeps the step well inside the 25-second limit.
  const probe = TASKS.find((t) => t.est);
  const createdById = { [probe.id]: await create(probe) };
  const rest = TASKS.filter((t) => t !== probe);
  (await inBatches(rest, 5, create)).forEach((issue, i) => { createdById[rest[i].id] = issue; });
  const key = Object.fromEntries(TASKS.map((t) => [t.id, createdById[t.id].key]));

  // In POST /issueLink the inwardIssue receives the outward phrase: "A blocks B".
  const links = TASKS.flatMap((t) => t.blocks.map((b) => [key[t.id], key[b]]));
  await inBatches(links, 6, ([a, b]) => jira(route`/rest/api/3/issueLink`, 'POST',
    { type: { name: 'Blocks' }, inwardIssue: { key: a }, outwardIssue: { key: b } }));
  await inBatches(EVIDENCE, 6, ([id, text]) => jira(route`/rest/api/3/issue/${key[id]}/comment`, 'POST', { body: adf(text(D)) }));
  // The keys go back to the page and come back with the next step: Jira's search index can lag a
  // few seconds behind new issues, so step 2 must not depend on finding them by search.
  return { step: 'issues', next: 'commitments', created: Object.values(key), links: links.length, carry: { keys: key } };
}

// Step 2: the commitments (each quoted in a comment on its deliverable, as if captured from it)
// and two confirmed decisions.
async function seedCommitments(projectKey, ownerAccountId, D, carry) {
  // Keys from step 1 (validated: must be issue keys of this project); search only as a fallback.
  const valid = (k) => typeof k === 'string' && k.startsWith(`${projectKey}-`) && /^[A-Z][A-Z0-9_]+-\d+$/.test(k);
  let key = Object.fromEntries(TASKS.map((t) => [t.id, carry?.keys?.[t.id]]).filter(([, k]) => valid(k)));
  if (Object.keys(key).length !== TASKS.length) {
    const bySummary = Object.fromEntries((await demoIssues(projectKey)).map((i) => [i.summary, i.key]));
    key = Object.fromEntries(TASKS.map((t) => [t.id, bySummary[t.summary]]));
  }
  const missing = TASKS.filter((t) => !key[t.id]).map((t) => t.summary);
  if (missing.length) return { error: `Demo issues missing: ${missing.join(', ')}. Clear the demo data and load it again.` };
  if ((await commitmentsForProject(projectKey)).some((c) => c.demo)) return { step: 'commitments', next: 'evaluate', offset: 0 };

  const now = new Date().toISOString();
  await inBatches(COMMITMENTS.map((spec, order) => ({ spec, order })), 4, async ({ spec, order }) => {
    const statement = spec.text(D);
    const source = await jira(route`/rest/api/3/issue/${key[spec.on]}/comment`, 'POST', { body: adf(`Agreed: ${statement}`) });
    await putCommitment({
      id: `cmt-${randomUUID()}`, type: 'commitment', projectKey, statement, providerTeam: spec.from, recipientTeam: spec.to,
      committedDate: D(spec.date), deliverableIssueKey: key[spec.on], dependentIssueKeys: spec.waits.map((w) => key[w]),
      ownerId: ownerAccountId, criticality: spec.crit, risk: 'unknown', lifecycle: 'open',
      sourceRef: { kind: 'comment', issueKey: key[spec.on], id: String(source.id) }, capturedAt: now, history: [],
      demo: true, seedOrder: order,
      ...(spec.confirmed
        ? { confirmation: 'confirmed', confirmedBy: ownerAccountId, confirmedAt: now, authority: 'owner' }
        : { confirmation: 'proposed' }),
    });
  });

  const decision = (statement, rules) => ({
    id: `dec-${randomUUID()}`, type: 'decision', projectKey, statement, rules, status: 'active', revision: 1,
    confirmation: 'confirmed', confirmedBy: ownerAccountId, confirmedAt: now, authority: 'owner',
    ownerId: ownerAccountId, sourceRef: { kind: 'issue', issueKey: key.payapi }, capturedAt: now, demo: true,
  });
  for (const d of [
    decision('Payments changes reach customers only after security review is approved.', [{
      ruleId: 'r1', effect: 'REQUIRE', actionType: 'CUSTOMER_RELEASE', scope: { component: 'payments' },
      condition: { field: 'securityReviewStatus', op: 'EQUALS', value: 'APPROVED' } }]),
    decision('Mock payment endpoints may be used for internal integration only.', [{
      ruleId: 'r1', effect: 'ALLOW_IF', actionType: 'USE_MOCK_ENDPOINTS', scope: { component: 'payments' },
      condition: { field: 'audience', op: 'EQUALS', value: 'internal' } }]),
  ]) await putDecision(d);
  return { step: 'commitments', next: 'evaluate', offset: 0, commitments: COMMITMENTS.length };
}

// Step 3: scores the commitments, upstream first (the order of COMMITMENTS), a few per call, so
// each one sees the risk of the promises it depends on.
async function seedEvaluate(projectKey, today, offset) {
  const list = (await commitmentsForProject(projectKey)).filter((c) => c.demo)
    .sort((a, b) => (a.seedOrder ?? 0) - (b.seedOrder ?? 0));
  for (const c of list.slice(offset, offset + EVALUATE_BATCH)) await reevaluate(c.id, today, { cascade: false });
  const next = offset + EVALUATE_BATCH;
  return next < list.length
    ? { step: 'evaluate', next: 'evaluate', offset: next, total: list.length }
    : { step: 'evaluate', done: true, total: list.length };
}

// Removes the demo: its Jira issues (found by label) and the Covenant records that point at them.
// Also recognises demo data loaded by earlier versions, which had no `demo` flag.
export async function clearDemo(projectKey) {
  const keys = new Set((await demoIssues(projectKey)).map((i) => i.key));
  const doomed = (await commitmentsForProject(projectKey)).filter((c) => c.demo || keys.has(c.deliverableIssueKey));
  await inBatches(doomed, 5, deleteCommitment);
  const decisions = (await activeDecisions(projectKey)).filter((d) => d.demo || keys.has(d.sourceRef?.issueKey));
  await inBatches(decisions, 5, (d) => deleteDecision(d.id));
  const failed = [];
  await inBatches([...keys], 5, async (key) => {
    try { await jira(route`/rest/api/3/issue/${key}?${new URLSearchParams({ deleteSubtasks: 'true' })}`, 'DELETE'); }
    catch { failed.push(key); }
  });
  return { deletedIssues: [...keys].filter((k) => !failed.includes(k)), failedIssues: failed,
    commitments: doomed.length, decisions: decisions.length };
}
