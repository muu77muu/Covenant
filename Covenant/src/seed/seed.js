import api, { route } from '@forge/api';
import { addDays } from '../engine/dates.js';
import { getCommitment, putCommitment, putDecision, commitmentsForProject, deleteCommitment, activeDecisions, recordOutcome, removeOutcomes,
  deleteDecision } from '../adapters/store.js';
import { reevaluate } from '../triggers/evaluate.js';
import { teamSlug } from '../engine/teams.js';

// Demo scenario: "Orbit v3.0", a small SaaS team shipping a new feature while keeping the current
// version healthy, two weeks out.
//
// Six roles, each covering varied work, as in most small teams: a product manager, a backend
// developer, a frontend developer, a QA engineer, a DevOps engineer and a support engineer. The same
// people build v3.0 (usage-based billing) and keep v2.x running (bugs, hotfixes, upgrades), so
// maintenance and feature work compete for them. Outside the team: the hosting provider
// (CloudHost), an enterprise customer (Northwind Corp) and the customers waiting for the announced
// launch. 20 Jira tasks, linked with Blocks links, and 18 commitments between them.
//
// The scenario is built so that the map shows every entry of its legend (checked by
// src/seed/__tests__/scenario.test.js, which runs it through the real risk and map code):
//
//   * Critical, breached: the backend developer's v2.x fix for Northwind's invoice rounding bug was
//     promised to QA yesterday.
//   * Critical, at risk with critical urgency: the DevOps engineer's hotfix 2.14.1 deploy, promised
//     to support for Northwind's escalation, and the backend developer's metering prototype.
//   * At risk (orange): QA's hotfix sign-off and v3.0 sign-off (two at-risk promises on one arrow:
//     an orange number), the usage tables, and CloudHost's maintenance window.
//   * On track: the spec and the migration rules (two on one arrow: a plain number), the
//     dashboard, the v3.0 release, Northwind's confirmation and more.
//   * Awaiting confirmation: the product manager's service credit and support's help articles.
//   * Delivered: the frontend developer's Safari PDF fix, marked Done in Jira while loading.
//   * A circular dependency between two teams: the product manager cannot sign off the pricing
//     spec without the backend developer's prototype and cost estimate, and the backend developer
//     cannot build the usage tables without that spec. Product manager <-> Backend developer.
//   * Every Blocks link joins two different roles (none is a step inside one role), and all but
//     two of them carry a promise.
//   * Exactly two Blocks links between teams have no promise, for the Suggestions tab and the
//     "blocks without a promise" list:
//       - payment SDK update -> hotfix regression test (frontend -> QA): magenta dashed;
//       - rating engine -> v3.0 billing tests (backend -> QA): thicker, because the late usage
//         tables (through the dashboard) make the billing tests finish after their due date.
//   * Renegotiation and history: the prototype's date was already moved once; QA, the backend
//     developer and CloudHost each have a date change waiting for an answer; QA's confidence in
//     the v3.0 sign-off is LOW.
//   * Two people, when the project has them. The person loading the demo plays the product manager,
//     the backend developer and the DevOps engineer; a second active user of the project (picked
//     automatically) plays the QA engineer, the frontend developer and the support engineer. Each
//     promise is owned by the person playing its providing role and recorded by the person playing
//     the waiting role, so most hand-offs cross between the two accounts: each one has promises of
//     its own, promises made to it, a change waiting for its answer and a proposal to confirm, and
//     can nudge the other. Tasks are assigned to the person playing their role. With nobody else in
//     the project, the loader plays every role (and decides changes as project admin).
//
// Loading creates many records, and a UI call may run for at most 25 seconds, so the page calls
// seed() in short steps: 'issues' (the tasks) -> 'links' (Blocks links and evidence comments) ->
// 'people' (assignees, finished tasks) -> 'commitments' -> 'evaluate' (in batches). Every record is marked
// `demo: true` and every issue carries the label covenant-demo.

const DEMO_LABEL = 'covenant-demo';
const EVALUATE_BATCH = 3;
const COMMIT_BATCH = 6;   // promises recorded per call (each also posts its source comment)

// ---------- the scenario ----------

const T = {
  pm: 'Product manager', be: 'Backend developer', fe: 'Frontend developer', qa: 'QA engineer',
  ops: 'DevOps engineer', support: 'Support engineer',
  host: 'CloudHost (hosting provider)', customer: 'Northwind Corp (customer)', customers: 'Customers (v3.0 launch)',
};

// id: local name; due: days from today (the task's Jira due date, i.e. its current forecast);
// est: remaining estimate; blocks: ids this task blocks; done: marked Done in Jira while loading
const TASKS = [
  // --- Product manager ---
  { id: 'spec', team: T.pm, summary: '[v3.0] Usage-based billing spec and pricing rules', due: 6, est: '1d',
    blocks: ['schema', 'dash'], text: 'Billable events, price tiers and rounding rules. Pricing needs the prototype\'s cost per million events.' },
  { id: 'migrate', team: T.pm, summary: '[v3.0] Rules for moving existing plans to metered billing', due: 8, est: '1d',
    blocks: ['rating'], text: 'How each current plan maps to the new tiers, including grandfathered discounts.' },
  { id: 'credit', team: T.pm, summary: '[v2.x] Approve service credit for Northwind\'s affected accounts', due: 4, est: '1d',
    blocks: ['verify'], text: 'A one-month credit for the 40 Northwind sub-accounts hit by the rounding bug.' },
  { id: 'announce', team: T.pm, summary: '[v3.0] Announce the launch to customers', due: 16, est: '1d',
    blocks: [], text: 'Launch email, in-app banner and pricing page update, on the date already announced to customers.' },
  // --- Backend developer ---
  { id: 'bug', team: T.be, summary: '[v2.x] Fix invoice rounding for multi-currency accounts', due: 3, est: '1d',
    blocks: ['qahot', 'qav3'], text: 'Escalation from Northwind Corp: invoices for 40 sub-accounts are off by one cent after currency conversion. The v3.0 rating engine reuses the fixed rounding.' },
  { id: 'proto', team: T.be, summary: '[v3.0] Metering prototype and cost estimate', due: 5, est: '1d',
    blocks: ['spec'], text: 'A working prototype of usage ingest, and what a million events cost to store and rate.' },
  { id: 'schema', team: T.be, summary: '[v3.0] Partitioned usage tables and ingest pipeline', due: 11, est: '3d',
    blocks: ['dash'], text: 'Production version of the metering schema, on Postgres 15 partitioned tables.' },
  { id: 'rating', team: T.be, summary: '[v3.0] Rating engine: usage to invoice lines', due: 12, est: '2d',
    blocks: ['qav3'], text: 'Turns metered usage into priced invoice lines.' },
  // --- Frontend developer ---
  { id: 'pdf', team: T.fe, summary: '[v2.x] Fix invoice PDF layout in Safari', due: 2, est: '1d', done: true,
    blocks: ['qahot'], text: 'Invoice PDFs cut off the totals column in Safari; ships in hotfix 2.14.1.' },
  { id: 'sdk', team: T.fe, summary: '[v2.x] Update the payment form SDK before support ends', due: 3, est: '1d',
    blocks: ['qahot'], text: 'The card form SDK version in v2.x loses support this month; the update rides in hotfix 2.14.1.' },
  { id: 'dash', team: T.fe, summary: '[v3.0] Customer usage dashboard', due: 12, est: '2d',
    blocks: ['qav3'], text: 'Admin-facing usage graphs, spend alerts and invoice preview, built on the new usage tables.' },
  // --- QA engineer ---
  { id: 'qahot', team: T.qa, summary: '[v2.x] Regression test hotfix 2.14.1', due: 5, est: '1d',
    blocks: ['hotfix'], text: 'Regression pass on billing, invoices and the payment form before the hotfix goes out.' },
  { id: 'qav3', team: T.qa, summary: '[v3.0] Billing accuracy and regression tests', due: 14, est: '2d',
    blocks: ['release'], text: 'v3.0 regression plus invoice accuracy against hand-calculated cases.' },
  // --- DevOps engineer ---
  { id: 'hotfix', team: T.ops, summary: '[v2.x] Deploy hotfix 2.14.1', due: 7, est: '1d',
    blocks: ['verify', 'email'], text: 'Deploy the rounding, PDF and SDK fixes to production, with the usual change record.' },
  { id: 'pg', team: T.ops, summary: 'Upgrade production Postgres 12 to 15 (end of life)', due: 10, est: '2d',
    blocks: ['docs'], text: 'Postgres 12 reaches end of life at CloudHost. The support runbook documents the new Postgres 15 failover steps.' },
  { id: 'release', team: T.ops, summary: '[v3.0] Release v3.0 to production', due: 15, est: '1d',
    blocks: ['announce'], text: 'Ship v3.0 after the go/no-go: QA sign-off on billing accuracy.' },
  // --- Support engineer ---
  { id: 'email', team: T.support, summary: '[v2.x] Invoice correction email for affected accounts', due: 8, est: '1d',
    blocks: [], text: 'Email explaining the corrected invoices and the credit to the 40 Northwind sub-accounts, sent once the hotfix is live.' },
  { id: 'verify', team: T.support, summary: '[v2.x] Confirm the fix with Northwind and close the escalation', due: 8, est: '1d',
    blocks: [], text: 'Walk Northwind through the corrected invoices; the escalation SLA ends on the committed date.' },
  { id: 'docs', team: T.support, summary: '[v3.0] Help articles and support runbook for usage billing', due: 13, est: '1d',
    blocks: ['announce'], text: 'Customer help articles, and the internal runbook for billing questions and Postgres 15 failover.' },
  // --- outside the team ---
  { id: 'window', team: T.host, summary: 'Managed Postgres maintenance window', due: 8,
    blocks: ['pg'], text: 'External: CloudHost runs major-version upgrades of managed Postgres only inside its regional maintenance window.' },
];

// The evidence behind the risks: comments as the people and outside parties would write them.
const EVIDENCE = [
  ['bug', (D) => `Backend developer: the rounding bug only reproduces with Northwind's tax settings. The fix is in code review; `
    + `expected ${D(3)}, not ${D(-1)} as promised to QA.`],
  ['proto', (D) => `Backend developer: I am on the Northwind escalation this week, so the metering prototype moves to ${D(5)}. `
    + `I promised the product manager ${D(3)}.`],
  ['spec', () => 'Product manager: I cannot set the price tiers without the prototype\'s cost estimate, and the usage tables '
    + 'cannot start without the signed-off spec. We are waiting on each other.'],
  ['sdk', () => 'QA engineer: I only found out today that the payment SDK update is in hotfix 2.14.1. Nobody gave me a date for it.'],
  ['window', (D) => `From CloudHost support: the managed Postgres maintenance window for our region moves from ${D(5)} to ${D(8)}.`],
  ['pg', (D) => `DevOps engineer: the upgrade can only run inside CloudHost's window, now ${D(8)}. Done by ${D(10)} at the earliest.`],
  ['verify', (D) => `Northwind Corp: under our support contract the corrected invoices must be confirmed by ${D(8)}. Our finance team is waiting.`],
  ['rating', () => 'QA engineer: nobody has given me a date for the rating engine, and the billing tests already run late behind the dashboard.'],
];

// on: deliverable task; waits: dependent tasks; date: committed date (days from today)
// Listed upstream first, so scoring sees the risk of what each one depends on.
const COMMITMENTS = [
  { on: 'pdf', from: T.fe, to: T.qa, date: 2, waits: ['qahot'], crit: 'normal', confirmed: true,
    text: (D) => `The frontend developer will hand the Safari invoice PDF fix to QA by ${D(2)}.` },
  { on: 'bug', from: T.be, to: T.qa, date: -1, waits: ['qahot', 'qav3'], crit: 'high', confirmed: true,
    text: (D) => `The backend developer will hand the v2.x invoice rounding fix to QA by ${D(-1)} for hotfix 2.14.1.` },
  { on: 'window', from: T.host, to: T.ops, date: 5, waits: ['pg'], crit: 'normal', confirmed: true,
    propose: { date: 8, reason: 'CloudHost moved the regional maintenance window to the 8th.' },
    text: (D) => `CloudHost will run our managed Postgres maintenance window on ${D(5)}.` },
  { on: 'credit', from: T.pm, to: T.support, date: 4, waits: ['verify'], crit: 'normal', confirmed: false,
    text: (D) => `The product manager will approve the service credit for Northwind's affected accounts by ${D(4)}.` },
  // the loop: Backend developer -> Product manager -> Backend developer
  { on: 'proto', from: T.be, to: T.pm, date: 3, waits: ['spec'], crit: 'high', confirmed: true,
    moved: { from: 1, reason: 'The billing event list changed after the customer interviews.' },
    text: (D) => `The backend developer will have the metering prototype and cost estimate ready by ${D(3)}.` },
  { on: 'spec', from: T.pm, to: T.be, date: 6, waits: ['schema'], crit: 'high', confirmed: true,
    text: (D) => `The product manager will sign off the usage-based billing spec by ${D(6)}.` },
  { on: 'migrate', from: T.pm, to: T.be, date: 8, waits: ['rating'], crit: 'normal', confirmed: true,
    text: (D) => `The product manager will settle the plan migration rules by ${D(8)}.` },
  { on: 'spec', from: T.pm, to: T.fe, date: 6, waits: ['dash'], crit: 'normal', confirmed: true,
    text: (D) => `The product manager will share the final spend-alert and invoice preview rules with the frontend developer by ${D(6)}.` },
  { on: 'qahot', from: T.qa, to: T.ops, date: 4, waits: ['hotfix'], crit: 'normal', confirmed: true,
    text: (D) => `QA will sign off hotfix 2.14.1 for deployment by ${D(4)}.` },
  { on: 'hotfix', from: T.ops, to: T.support, date: 5, waits: ['verify', 'email'], crit: 'critical', confirmed: true,
    text: (D) => `The DevOps engineer will deploy hotfix 2.14.1 to production by ${D(5)}.` },
  { on: 'verify', from: T.support, to: T.customer, date: 8, waits: [], crit: 'critical', confirmed: true,
    text: (D) => `Support will confirm corrected invoices with Northwind Corp by ${D(8)}, within the escalation SLA.` },
  { on: 'schema', from: T.be, to: T.fe, date: 10, waits: ['dash'], crit: 'normal', confirmed: true,
    propose: { date: 11, reason: 'The spec sign-off is waiting on the prototype, so the usage tables start later.' },
    text: (D) => `The backend developer will have the usage tables and ingest pipeline live in staging by ${D(10)}.` },
  { on: 'dash', from: T.fe, to: T.qa, date: 12, waits: ['qav3'], crit: 'normal', confirmed: true,
    text: (D) => `The frontend developer will hand the usage dashboard to QA by ${D(12)}.` },
  { on: 'qav3', from: T.qa, to: T.ops, date: 14, waits: ['release'], crit: 'normal', confirmed: true,
    confidence: { level: 'low', note: 'The rating engine reaches QA two days before the date at best.' },
    propose: { date: 15, reason: 'The rating engine reaches QA late, so billing accuracy needs one more day.' },
    text: (D) => `QA will sign off v3.0 regression and billing accuracy by ${D(14)}.` },
  { on: 'release', from: T.ops, to: T.customers, date: 15, waits: ['announce'], crit: 'critical', confirmed: true,
    text: (D) => `The DevOps engineer will release v3.0 to production by ${D(15)}, the launch date announced to customers.` },
  { on: 'pg', from: T.ops, to: T.support, date: 10, waits: ['docs'], crit: 'normal', confirmed: true,
    text: (D) => `The DevOps engineer will have production on Postgres 15 by ${D(10)}, so support can write the failover runbook.` },
  { on: 'docs', from: T.support, to: T.customers, date: 13, waits: ['announce'], crit: 'normal', confirmed: false,
    text: (D) => `Support will publish the usage billing help articles by ${D(13)}, before launch.` },
  { on: 'email', from: T.support, to: T.customer, date: 8, waits: [], crit: 'normal', confirmed: true,
    text: (D) => `Support will send the invoice correction email to Northwind's affected accounts by ${D(8)}.` },
];

// Exported for tests (src/seed/__tests__/scenario.test.js), which check the scenario holds together.
// Track record: how the team's earlier promises turned out (v2.6 to v2.9, the last four months),
// so the Track record tab has a history to show. Only the ledger entry is stored; these promises
// are long closed and have no Jira issues. ago: days before today it closed; first/final: days
// before the close that the date first promised and the final date fell (negative = after it).
//   result: on_time | after_change | late | missed (engine/reliability.js)
const PAST = [
  [T.be, T.fe, 'on_time', 118, 2, 2], [T.be, T.qa, 'on_time', 96, 1, 1], [T.be, T.fe, 'late', 70, 0, -4],
  [T.be, T.pm, 'on_time', 41, 3, 3], [T.be, T.fe, 'after_change', 20, -3, 0],
  [T.ops, T.customers, 'late', 110, 0, -6], [T.ops, T.support, 'missed', 64, 0, -5], [T.ops, T.support, 'on_time', 35, 1, 1],
  [T.ops, T.customers, 'late', 15, -5, -3],
  [T.fe, T.qa, 'after_change', 100, -4, 1], [T.fe, T.qa, 'after_change', 55, -2, 0], [T.fe, T.qa, 'on_time', 25, 2, 2],
  [T.qa, T.ops, 'on_time', 90, 0, 0], [T.qa, T.ops, 'on_time', 48, 1, 1], [T.qa, T.ops, 'on_time', 12, 2, 2],
  [T.pm, T.be, 'on_time', 105, 4, 4], [T.pm, T.fe, 'late', 60, 0, -2],
  [T.host, T.ops, 'late', 80, 0, -9], [T.host, T.ops, 'on_time', 30, 1, 1],
  [T.support, T.customer, 'on_time', 44, 1, 1],
];
export const SCENARIO = { TASKS, EVIDENCE, COMMITMENTS, PAST };

export function pastOutcomes(projectKey, today) {
  const at = (n) => new Date(Date.parse(today) - n * 86400000).toISOString().slice(0, 10);
  return PAST.map(([provider, recipient, result, ago, first, final], i) => {
    const firstDate = at(ago + first);
    const finalDate = at(ago + final);
    const moves = firstDate < finalDate ? 1 : 0;
    return { id: `demo-past-${projectKey}-${i}`, issueKey: null, provider, recipient, firstDate, finalDate, closedOn: at(ago), result,
      moves, daysMoved: moves ? Math.round((Date.parse(finalDate) - Date.parse(firstDate)) / 86400000) : 0,
      lateBy: ['late', 'missed'].includes(result) ? Math.max(0, -final) : 0, demo: true };
  });
}

// ---------- who plays which role ----------

// Roles played by the second person, when the project has one.
export const PARTNER_ROLES = [T.qa, T.fe, T.support];
const EXTERNAL = new Set([T.host, T.customer, T.customers]);

// The account playing a role. Outside parties (CloudHost, customers) have no account: the loader
// tracks them.
export const playedBy = (role, me, partner) => (partner && PARTNER_ROLES.includes(role) ? partner : me);

// Who owns, records and is escalated to for one commitment:
//   owner     plays the providing role (promised it, confirms it, proposes changes, sets confidence)
//   recorder  plays the waiting role (the other side: accepts or rejects changes)
//   contact   for critical promises with two people: the other person, so escalations reach someone
//             besides the owner
export function castFor(spec, me, partner) {
  const owner = playedBy(spec.from, me, partner);
  const recorder = EXTERNAL.has(spec.to) ? me : playedBy(spec.to, me, partner);
  const other = partner && owner === me ? partner : me;
  return { owner, recorder, contact: partner && spec.crit === 'critical' ? other : null };
}

// A second active person who can be assigned issues in the project (not the loader), or null.
// Sorted by account id, so every step of one load picks the same person.
async function demoPartner(projectKey, me) {
  try {
    const users = await jira(route`/rest/api/3/user/assignable/search?${new URLSearchParams({ project: projectKey, maxResults: '50' })}`);
    const u = (users ?? []).filter((x) => x.accountType === 'atlassian' && x.active !== false && x.accountId !== me)
      .sort((a, b) => a.accountId.localeCompare(b.accountId))[0];
    return u ? { accountId: u.accountId, displayName: u.displayName } : null;
  } catch { return null; }
}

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
  if (step === 'issues') return seedIssues(projectKey, ownerAccountId, D);
  if (step === 'links') return seedLinks(projectKey, D, carry);
  if (step === 'people') return seedPeople(projectKey, ownerAccountId, carry);
  if (step === 'commitments') return seedCommitments(projectKey, ownerAccountId, D, carry, offset);
  if (step === 'evaluate') return seedEvaluate(projectKey, today, offset);
  throw new Error(`unknown seed step ${step}`);
}

// Step 1: the 20 tasks.
async function seedIssues(projectKey, me, D) {
  const existing = await demoIssues(projectKey);
  if (existing.length) {
    // A load that stopped part-way (for example, a step ran out of time) is finished instead of
    // refused: when every demo task is there but not every promise, it carries on from the
    // assignees, then records the promises that are missing.
    const have = new Set(existing.map((i) => i.summary));
    const promises = (await commitmentsForProject(projectKey, { which: 'all' })).filter((c) => c.demo).length;
    if (TASKS.every((t) => have.has(t.summary)) && promises < COMMITMENTS.length) {
      const key = Object.fromEntries(TASKS.map((t) => [t.id, existing.find((i) => i.summary === t.summary).key]));
      return { step: 'issues', next: 'people', created: Object.values(key), resumed: true, carry: { keys: key } };
    }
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

  // The keys go back to the page and come back with each next step: Jira's search index can lag a
  // few seconds behind new issues, so later steps must not depend on finding them by search.
  return { step: 'issues', next: 'links', created: Object.values(key), carry: { keys: key } };
}

// The demo's issue keys by task id: from the page (validated: issue keys of this project), or by
// searching for the demo label when the page has none. Returns { key } or { error }.
async function demoKeys(projectKey, carry) {
  const valid = (k) => typeof k === 'string' && k.startsWith(`${projectKey}-`) && /^[A-Z][A-Z0-9_]+-\d+$/.test(k);
  let key = Object.fromEntries(TASKS.map((t) => [t.id, carry?.keys?.[t.id]]).filter(([, k]) => valid(k)));
  if (Object.keys(key).length !== TASKS.length) {
    const bySummary = Object.fromEntries((await demoIssues(projectKey)).map((i) => [i.summary, i.key]));
    key = Object.fromEntries(TASKS.map((t) => [t.id, bySummary[t.summary]]));
  }
  const missing = TASKS.filter((t) => !key[t.id]).map((t) => t.summary);
  return missing.length ? { error: `Demo issues missing: ${missing.join(', ')}. Clear the demo data and load it again.` } : { key };
}

// Step 2: the Blocks links between the tasks and the evidence comments.
async function seedLinks(projectKey, D, carry) {
  const { key, error } = await demoKeys(projectKey, carry);
  if (error) return { error };
  // In POST /issueLink the inwardIssue receives the outward phrase: "A blocks B".
  const links = TASKS.flatMap((t) => t.blocks.map((b) => [key[t.id], key[b]]));
  await inBatches(links, 6, ([a, b]) => jira(route`/rest/api/3/issueLink`, 'POST',
    { type: { name: 'Blocks' }, inwardIssue: { key: a }, outwardIssue: { key: b } }));
  // A comment Jira refuses is left out; the load goes on.
  await inBatches(EVIDENCE, 6, ([id, text]) => jira(route`/rest/api/3/issue/${key[id]}/comment`, 'POST', { body: adf(text(D)) }).catch(() => null));
  return { step: 'links', next: 'people', links: links.length, carry: { keys: key } };
}

// Step 3: assignees, and the tasks already finished.
async function seedPeople(projectKey, me, carry) {
  const { key, error } = await demoKeys(projectKey, carry);
  if (error) return { error };
  // Each task goes to the person playing its role (outside parties' tasks stay unassigned). A task
  // that cannot be assigned (for example, the person lacks permission) simply stays unassigned.
  const partner = await demoPartner(projectKey, me);
  await inBatches(TASKS.filter((t) => !EXTERNAL.has(t.team)), 6, (t) =>
    jira(route`/rest/api/3/issue/${key[t.id]}/assignee`, 'PUT', { accountId: playedBy(t.team, me, partner?.accountId) }).catch(() => null));
  // Tasks already finished (the Safari PDF fix) move to a Done status, so the map shows a delivered
  // promise. Workflows differ between projects: the first transition into the "done" category is
  // used. If there is none, or it needs a screen, the task stays open and that promise on track.
  const finished = await inBatches(TASKS.filter((t) => t.done), 3, async (t) => {
    try {
      const r = await jira(route`/rest/api/3/issue/${key[t.id]}/transitions`);
      const toDone = (r?.transitions ?? []).find((tr) => tr.to?.statusCategory?.key === 'done');
      if (!toDone) return null;
      await jira(route`/rest/api/3/issue/${key[t.id]}/transitions`, 'POST', { transition: { id: toDone.id } });
      return key[t.id];
    } catch { return null; }
  });
  return { step: 'people', next: 'commitments', partner: partner?.displayName ?? null,
    // not "done": the page reads { done } as "loading finished"
    finishedTasks: finished.filter(Boolean),
    carry: { keys: key } };
}

// Step 4: the commitments (each quoted in a comment on its deliverable, as if captured from it)
// and two confirmed decisions.
// Recorded a few per call (offset), with fixed ids, so a call that is repeated or cut short never
// makes a promise twice: one already stored is skipped.
async function seedCommitments(projectKey, me, D, carry, offset = 0) {
  const { key, error } = await demoKeys(projectKey, carry);
  if (error) return { error };
  if (offset === 0) {
    // Demo promises left from an earlier load whose tasks are gone would hide nothing but clutter
    // the board: they are removed first.
    const current = new Set(Object.values(key));
    const stale = (await commitmentsForProject(projectKey, { which: 'all' })).filter((c) => c.demo && !current.has(c.deliverableIssueKey));
    await inBatches(stale, 5, deleteCommitment);
  }

  const partner = (await demoPartner(projectKey, me))?.accountId ?? null;
  const now = new Date().toISOString();
  const earlier = (days) => new Date(Date.now() - days * 86_400_000).toISOString();
  const idOf = (order) => `cmt-demo-${projectKey}-${order}`;
  const batch = COMMITMENTS.map((spec, order) => ({ spec, order })).slice(offset, offset + COMMIT_BATCH);
  await inBatches(batch, 3, async ({ spec, order }) => {
    if (await getCommitment(idOf(order))) return;   // already recorded by an earlier call
    const statement = spec.text(D);
    const { owner, recorder, contact } = castFor(spec, me, partner);
    // History as it would have built up: recorded and confirmed a few days ago, plus an accepted
    // date change for the promises that already moved once.
    const history = [{ type: 'created', at: earlier(4), by: recorder, via: 'captured from a Jira comment' }];
    if (spec.confirmed) history.push({ type: 'confirmed', at: earlier(4), by: owner, authority: 'owner' });
    if (spec.moved) {
      const change = { oldDate: D(spec.moved.from), newDate: D(spec.date), reason: spec.moved.reason, proposedBy: owner, proposedAt: earlier(2) };
      history.push({ type: 'change_proposed', at: earlier(2), by: owner, change },
        { type: 'change_accepted', at: earlier(2), by: recorder, authority: recorder === owner ? 'owner' : 'requester', change, fromDate: D(spec.moved.from), toDate: D(spec.date) });
    }
    const extra = {};
    if (spec.propose) {
      extra.pendingChange = { id: `chg-demo-${order}`, oldDate: D(spec.date), newDate: D(spec.propose.date), oldStatement: null, newStatement: null,
        reason: spec.propose.reason, proposedBy: owner, proposedAt: now };
      history.push({ type: 'change_proposed', at: now, by: owner, change: extra.pendingChange });
    }
    if (spec.confidence) {
      Object.assign(extra, { confidence: spec.confidence.level, confidenceNote: spec.confidence.note, confidenceUpdatedAt: now });
      history.push({ type: 'confidence', at: now, by: owner, level: spec.confidence.level, note: spec.confidence.note });
    }
    // The comment the promise was "captured from". If Jira refuses it, the promise still gets
    // recorded, with the issue itself as its source.
    const source = await jira(route`/rest/api/3/issue/${key[spec.on]}/comment`, 'POST', { body: adf(`Agreed: ${statement}`) }).catch(() => null);
    await putCommitment({
      id: idOf(order), type: 'commitment', projectKey, statement, providerTeam: spec.from, recipientTeam: spec.to,
      committedDate: D(spec.date), deliverableIssueKey: key[spec.on], dependentIssueKeys: spec.waits.map((w) => key[w]),
      ownerId: owner, criticality: spec.crit, ...(contact ? { escalationContactId: contact } : {}), risk: 'unknown', lifecycle: 'open',
      sourceRef: source?.id ? { kind: 'comment', issueKey: key[spec.on], id: String(source.id) } : { kind: 'issue', issueKey: key[spec.on] }, capturedAt: earlier(4), capturedBy: recorder,
      history, ...extra, demo: true, seedOrder: order,
      ...(spec.confirmed
        ? { confirmation: 'confirmed', confirmedBy: owner, confirmedAt: now, authority: 'owner' }
        : { confirmation: 'proposed' }),
    });
  });

  const next = offset + COMMIT_BATCH;
  if (next < COMMITMENTS.length) {
    return { step: 'commitments', next: 'commitments', offset: next, recorded: next, total: COMMITMENTS.length, carry: { keys: key } };
  }

  const decision = (n, statement, rules) => ({
    id: `dec-demo-${projectKey}-${n}`, type: 'decision', projectKey, statement, rules, status: 'active', revision: 1,
    confirmation: 'confirmed', confirmedBy: me, confirmedAt: now, authority: 'owner',
    ownerId: me, sourceRef: { kind: 'issue', issueKey: key.release }, capturedAt: now, demo: true,
  });
  for (const d of [
    decision(1, 'Billing changes reach customers only after the security review is approved.', [{
      ruleId: 'r1', effect: 'REQUIRE', actionType: 'CUSTOMER_RELEASE', scope: { component: 'billing' },
      condition: { field: 'securityReviewStatus', op: 'EQUALS', value: 'APPROVED' } }]),
    decision(2, 'Mock billing endpoints may be used for internal integration only.', [{
      ruleId: 'r1', effect: 'ALLOW_IF', actionType: 'USE_MOCK_ENDPOINTS', scope: { component: 'billing' },
      condition: { field: 'audience', op: 'EQUALS', value: 'internal' } }]),
  ]) await putDecision(d);
  // The team's track record from earlier releases (Track record tab).
  await recordOutcome(projectKey, pastOutcomes(projectKey, D(0)));   // one write for all of them
  return { step: 'commitments', next: 'evaluate', offset: 0, recorded: COMMITMENTS.length, total: COMMITMENTS.length };
}

// Step 5: scores the commitments, upstream first (the order of COMMITMENTS), a few per call, so
// each one sees the risk of the promises it depends on.
async function seedEvaluate(projectKey, today, offset) {
  const list = (await commitmentsForProject(projectKey)).filter((c) => c.demo)
    .sort((a, b) => (a.seedOrder ?? 0) - (b.seedOrder ?? 0));
  for (const c of list.slice(offset, offset + EVALUATE_BATCH)) await reevaluate(c.id, today, { cascade: false });
  const next = offset + EVALUATE_BATCH;
  return next < list.length
    ? { step: 'evaluate', next: 'evaluate', offset: next, total: list.length }
    : list.length < COMMITMENTS.length
      ? { error: `Only ${list.length} of the ${COMMITMENTS.length} demo promises were recorded. Choose Load demo data again to finish.` }
      : { step: 'evaluate', done: true, total: list.length };
}

// Removes the demo: its Jira issues (found by label) and the Covenant records that point at them.
// Also recognises demo data loaded by earlier versions, which had no `demo` flag.
export async function clearDemo(projectKey) {
  const keys = new Set((await demoIssues(projectKey)).map((i) => i.key));
  const doomed = (await commitmentsForProject(projectKey, { which: 'all' })).filter((c) => c.demo || keys.has(c.deliverableIssueKey));
  await inBatches(doomed, 5, deleteCommitment);
  const decisions = (await activeDecisions(projectKey)).filter((d) => d.demo || keys.has(d.sourceRef?.issueKey));
  await inBatches(decisions, 5, (d) => deleteDecision(d.id));
  const ids = new Set(doomed.map((c) => c.id));
  await removeOutcomes(projectKey, (o) => !o.demo && !ids.has(o.id));
  const failed = [];
  await inBatches([...keys], 5, async (key) => {
    try { await jira(route`/rest/api/3/issue/${key}?${new URLSearchParams({ deleteSubtasks: 'true' })}`, 'DELETE'); }
    catch { failed.push(key); }
  });
  return { deletedIssues: [...keys].filter((k) => !failed.includes(k)), failedIssues: failed,
    commitments: doomed.length, decisions: decisions.length };
}
