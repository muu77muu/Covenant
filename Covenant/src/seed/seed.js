import api, { route } from '@forge/api';
import { randomUUID } from 'node:crypto';
import { addDays } from '../engine/dates.js';
import { putCommitment, putDecision, commitmentsForProject, deleteCommitment, activeDecisions,
  deleteDecision } from '../adapters/store.js';
import { reevaluate } from '../triggers/evaluate.js';
import { teamSlug } from '../engine/teams.js';

// Demo scenario: "Orbit v3.0", a small SaaS team shipping a new feature while keeping the current
// version healthy, two weeks out.
//
// Eight people, each in a role that covers varied work, as in most real teams: a product manager,
// a designer, a tech lead, a backend developer, a frontend developer, a QA engineer, a DevOps
// engineer and a support engineer. The same people build v3.0 (usage-based billing) and keep v2.x
// running (bugs, hotfixes, upgrades), so maintenance and feature work compete for them. Outside
// the team: the hosting provider (CloudHost), an enterprise customer (Northwind Corp) and the
// customers waiting for the announced launch. 20 Jira tasks, linked with Blocks links, and 17
// commitments between them. What goes wrong, and why it matters:
//
//   * Maintenance hits first. The backend developer's v2.x fix for Northwind's invoice rounding bug
//     was promised to QA yesterday (BREACHED), so the 2.14.1 hotfix and the support engineer's SLA
//     promise to Northwind (CRITICAL) are AT RISK behind it.
//   * A circular dependency: the tech lead cannot sign off the v3.0 architecture without the backend
//     developer's prototype, and the backend developer cannot build the schema without that sign-off
//     and the tech lead's Postgres upgrade. Backend developer -> Tech lead -> Backend developer.
//     Both are late: the prototype because the backend developer is on the escalation, the upgrade
//     because CloudHost moved its maintenance window.
//   * So the v3.0 launch promise to customers (CRITICAL) is AT RISK.
//   * The designer's correction email and the support engineer's help articles are still PROPOSALS.
//   * Renegotiation and history: the prototype's date was already moved once (it was due earlier),
//     and the tech lead has PROPOSED moving the Postgres upgrade to after CloudHost's new window;
//     the backend developer (or a project admin) has to accept or reject that.
//   * Confidence: QA has said its confidence in the v3.0 sign-off is LOW, so it is at risk before
//     any date has slipped.
//   * Two people, when the project has them. The person loading the demo plays the product manager,
//     designer, tech lead, backend developer and DevOps engineer; a second active user of the project
//     (picked automatically) plays the QA engineer, frontend developer and support engineer. Each
//     promise is owned by the person playing its providing role and recorded by the person playing
//     the waiting role, so most hand-offs cross between the two accounts: each one has promises of
//     its own, promises made to it, a change waiting for its answer and a proposal to confirm, and
//     can nudge the other. Tasks are assigned to the person playing their role. With nobody else in
//     the project, the loader plays every role (and decides changes as project admin).
//   * Suggestions: four Blocks links between roles have no promise yet (spec -> designs,
//     rating engine -> QA, dashboard -> QA, help articles -> announcement); the Suggestions tab
//     offers them.
//
// Loading creates many records, and a UI call may run for at most 25 seconds, so the page calls
// seed() in steps: 'issues' -> 'commitments' -> 'evaluate' (in batches). Every record is marked
// `demo: true` and every issue carries the label covenant-demo.

const DEMO_LABEL = 'covenant-demo';
const EVALUATE_BATCH = 3;

// ---------- the scenario ----------

const T = {
  pm: 'Product manager', design: 'Designer', lead: 'Tech lead', be: 'Backend developer', fe: 'Frontend developer',
  qa: 'QA engineer', ops: 'DevOps engineer', support: 'Support engineer',
  host: 'CloudHost (hosting provider)', customer: 'Northwind Corp (customer)', customers: 'Customers (v3.0 launch)',
};

// id: local name; due: days from today (the task's Jira due date, i.e. its current forecast);
// est: remaining estimate; blocks: ids this task blocks
const TASKS = [
  // --- Product manager ---
  { id: 'spec', team: T.pm, summary: '[v3.0] Usage-based billing spec and pricing rules', due: 1, est: '1d',
    blocks: ['proto', 'design'], text: 'Billable events, price tiers, rounding rules and how existing plans move to metered billing.' },
  { id: 'announce', team: T.pm, summary: '[v3.0] Announce the launch to customers', due: 15, est: '1d',
    blocks: [], text: 'Launch email, in-app banner and pricing page update, on the date already announced to customers.' },
  // --- Designer ---
  { id: 'design', team: T.design, summary: '[v3.0] Usage dashboard designs', due: 4, est: '2d',
    blocks: ['dash'], text: 'Usage graphs, spend alerts and the invoice preview for account admins.' },
  { id: 'email', team: T.design, summary: '[v2.x] Invoice correction email for affected accounts', due: 5, est: '1d',
    blocks: ['verify'], text: 'Email explaining the corrected invoices to the 40 Northwind sub-accounts hit by the rounding bug.' },
  // --- Tech lead ---
  { id: 'arch', team: T.lead, summary: '[v3.0] Architecture and capacity sign-off for metering', due: 7, est: '1d',
    blocks: ['schema'], text: 'Review the metering prototype: partitioning, retention and expected event volume.' },
  { id: 'pg', team: T.lead, summary: 'Upgrade production Postgres 12 to 15 (end of life)', due: 9, est: '2d',
    blocks: ['schema'], text: 'Postgres 12 reaches end of life at CloudHost; v3.0 metering also needs Postgres 15 partitioning.' },
  { id: 'secrev', team: T.lead, summary: '[v3.0] Security and code review of billing changes', due: 12, est: '1d',
    blocks: ['release'], text: 'Threat model and review of usage data, invoice storage and the rating code.' },
  // --- Backend developer ---
  { id: 'bug', team: T.be, summary: '[v2.x] Fix invoice rounding for multi-currency accounts', due: 3, est: '1d',
    blocks: ['qahot'], text: 'Escalation from Northwind Corp: invoices for 40 sub-accounts are off by one cent after currency conversion.' },
  { id: 'proto', team: T.be, summary: '[v3.0] Metering schema prototype', due: 5, est: '1d',
    blocks: ['arch'], text: 'A working prototype of the usage tables and ingest, for the tech lead\'s architecture review.' },
  { id: 'schema', team: T.be, summary: '[v3.0] Partitioned usage tables and ingest pipeline', due: 11, est: '3d',
    blocks: ['rating', 'dash'], text: 'Production version of the metering schema, on Postgres 15 partitioned tables.' },
  { id: 'rating', team: T.be, summary: '[v3.0] Rating engine: usage to invoice lines', due: 12, est: '2d',
    blocks: ['qav3'], text: 'Turns metered usage into priced invoice lines.' },
  // --- Frontend developer ---
  { id: 'pdf', team: T.fe, summary: '[v2.x] Fix invoice PDF layout in Safari', due: 2, est: '1d',
    blocks: ['qahot'], text: 'Invoice PDFs cut off the totals column in Safari; ships in the same hotfix.' },
  { id: 'dash', team: T.fe, summary: '[v3.0] Customer usage dashboard', due: 12, est: '2d',
    blocks: ['qav3'], text: 'Admin-facing usage dashboard built from the designs and the new usage tables.' },
  // --- QA engineer ---
  { id: 'qahot', team: T.qa, summary: '[v2.x] Regression test hotfix 2.14.1', due: 4, est: '1d',
    blocks: ['hotfix'], text: 'Regression pass on billing and invoices before the hotfix goes out.' },
  { id: 'qav3', team: T.qa, summary: '[v3.0] Billing accuracy and regression tests', due: 13, est: '2d',
    blocks: ['release'], text: 'v3.0 regression plus invoice accuracy against hand-calculated cases.' },
  // --- DevOps engineer ---
  { id: 'hotfix', team: T.ops, summary: '[v2.x] Deploy hotfix 2.14.1', due: 5, est: '1d',
    blocks: ['verify'], text: 'Deploy the rounding and PDF fixes to production, with the usual change record.' },
  { id: 'release', team: T.ops, summary: '[v3.0] Release v3.0 to production', due: 15, est: '1d',
    blocks: ['announce'], text: 'Ship v3.0 after the go/no-go: QA sign-off and the security review.' },
  // --- Support engineer ---
  { id: 'verify', team: T.support, summary: '[v2.x] Confirm the fix with Northwind and close the escalation', due: 6, est: '1d',
    blocks: [], text: 'Walk Northwind through the corrected invoices; the escalation SLA ends on the committed date.' },
  { id: 'docs', team: T.support, summary: '[v3.0] Help articles and support runbook for usage billing', due: 13, est: '1d',
    blocks: ['announce'], text: 'Customer help articles and the internal runbook for billing questions.' },
  // --- outside the team ---
  { id: 'window', team: T.host, summary: 'Managed Postgres maintenance window', due: 8,
    blocks: ['pg'], text: 'External: CloudHost runs major-version upgrades of managed Postgres only inside its regional maintenance window.' },
];

// The evidence behind the risks: comments as the people and outside parties would write them.
const EVIDENCE = [
  ['bug', (D) => `Backend developer: the rounding bug only reproduces with Northwind's tax settings. The fix is in code review; `
    + `expected ${D(3)}, not ${D(-1)} as promised to QA.`],
  ['proto', (D) => `Backend developer: I am on the Northwind escalation this week, so the metering prototype moves to ${D(5)}. `
    + `I promised the tech lead ${D(3)}.`],
  ['arch', (D) => 'Tech lead: I cannot sign off the architecture without the prototype, and the schema cannot start without my '
    + 'sign-off and the Postgres upgrade. We are waiting on each other.'],
  ['window', (D) => `From CloudHost support: the managed Postgres maintenance window for our region moved from ${D(5)} to ${D(8)}.`],
  ['pg', (D) => `Tech lead: the upgrade can only run inside CloudHost's window, now ${D(8)}. Done by ${D(9)} at the earliest.`],
  ['verify', (D) => `Northwind Corp: under our support contract the corrected invoices must be confirmed by ${D(6)}. Our finance team is waiting.`],
  ['release', (D) => `DevOps engineer: v3.0 can ship on ${D(15)} at the earliest unless the usage tables land by ${D(9)}.`],
];

// on: deliverable task; waits: dependent tasks; date: committed date (days from today)
const COMMITMENTS = [
  { on: 'spec', from: T.pm, to: T.be, date: 1, waits: ['proto'], crit: 'normal', confirmed: true,
    text: (D) => `The product manager will sign off the usage-based billing spec by ${D(1)}.` },
  { on: 'bug', from: T.be, to: T.qa, date: -1, waits: ['qahot'], crit: 'high', confirmed: true,
    text: (D) => `The backend developer will hand the v2.x invoice rounding fix to QA by ${D(-1)} for hotfix 2.14.1.` },
  { on: 'pdf', from: T.fe, to: T.qa, date: 2, waits: ['qahot'], crit: 'normal', confirmed: true,
    text: (D) => `The frontend developer will hand the Safari invoice PDF fix to QA by ${D(2)}.` },
  { on: 'window', from: T.host, to: T.lead, date: 5, waits: ['pg'], crit: 'high', confirmed: true,
    text: (D) => `CloudHost will run our managed Postgres maintenance window on ${D(5)}.` },
  { on: 'design', from: T.design, to: T.fe, date: 4, waits: ['dash'], crit: 'normal', confirmed: true,
    propose: { date: 5, reason: 'Dark-mode variants were added to the dashboard scope after the review.' },
    text: (D) => `The designer will hand over the usage dashboard designs by ${D(4)}.` },
  { on: 'email', from: T.design, to: T.support, date: 5, waits: ['verify'], crit: 'normal', confirmed: false,
    text: (D) => `The designer will have the invoice correction email ready for support by ${D(5)}.` },
  { on: 'qahot', from: T.qa, to: T.ops, date: 4, waits: ['hotfix'], crit: 'high', confirmed: true,
    propose: { date: 5, reason: 'The rounding fix reached QA a day late, so the hotfix sign-off needs one more day.' },
    text: (D) => `QA will sign off hotfix 2.14.1 for deployment by ${D(4)}.` },
  { on: 'hotfix', from: T.ops, to: T.support, date: 5, waits: ['verify'], crit: 'critical', confirmed: true,
    text: (D) => `The DevOps engineer will deploy hotfix 2.14.1 to production by ${D(5)}.` },
  { on: 'verify', from: T.support, to: T.customer, date: 6, waits: [], crit: 'critical', confirmed: true,
    text: (D) => `Support will confirm corrected invoices with Northwind Corp by ${D(6)}, within the escalation SLA.` },
  // the loop: Backend developer -> Tech lead -> Backend developer
  { on: 'proto', from: T.be, to: T.lead, date: 3, waits: ['arch'], crit: 'high', confirmed: true,
    moved: { from: 1, reason: 'The spec sign-off moved by two days.' },
    text: (D) => `The backend developer will have the metering schema prototype ready for architecture review by ${D(3)}.` },
  { on: 'arch', from: T.lead, to: T.be, date: 6, waits: ['schema'], crit: 'high', confirmed: true,
    text: (D) => `The tech lead will sign off the metering architecture by ${D(6)}.` },
  { on: 'pg', from: T.lead, to: T.be, date: 7, waits: ['schema'], crit: 'high', confirmed: true,
    propose: { date: 9, reason: 'CloudHost moved the maintenance window to the 8th; the upgrade can only run inside it.' },
    text: (D) => `The tech lead will have production on Postgres 15 by ${D(7)} so metering can use partitioned tables.` },
  { on: 'schema', from: T.be, to: T.fe, date: 9, waits: ['dash'], crit: 'high', confirmed: true,
    text: (D) => `The backend developer will have the usage tables and ingest pipeline live in staging by ${D(9)}.` },
  { on: 'secrev', from: T.lead, to: T.ops, date: 12, waits: ['release'], crit: 'high', confirmed: true,
    text: (D) => `The tech lead will complete the v3.0 billing security review by ${D(12)}.` },
  { on: 'qav3', from: T.qa, to: T.ops, date: 13, waits: ['release'], crit: 'high', confirmed: true,
    confidence: { level: 'low', note: 'The rating engine and the dashboard reach QA two days before the date at best.' },
    text: (D) => `QA will sign off v3.0 regression and billing accuracy by ${D(13)}.` },
  { on: 'docs', from: T.support, to: T.customers, date: 13, waits: [], crit: 'normal', confirmed: false,
    text: (D) => `Support will publish the usage billing help articles by ${D(13)}, before launch.` },
  { on: 'release', from: T.ops, to: T.customers, date: 14, waits: ['announce'], crit: 'critical', confirmed: true,
    text: (D) => `The DevOps engineer will release v3.0 to production by ${D(14)}, the launch date announced to customers.` },
];

// Exported for tests (src/seed/__tests__/scenario.test.js), which check the scenario holds together.
export const SCENARIO = { TASKS, EVIDENCE, COMMITMENTS };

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
  if (step === 'commitments') return seedCommitments(projectKey, ownerAccountId, D, carry);
  if (step === 'evaluate') return seedEvaluate(projectKey, today, offset);
  throw new Error(`unknown seed step ${step}`);
}

// Step 1: the 20 tasks, their Blocks links and the evidence comments.
async function seedIssues(projectKey, me, D) {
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
  // Each task goes to the person playing its role (outside parties' tasks stay unassigned). A task
  // that cannot be assigned (for example, the person lacks permission) simply stays unassigned.
  const partner = await demoPartner(projectKey, me);
  await inBatches(TASKS.filter((t) => !EXTERNAL.has(t.team)), 6, (t) =>
    jira(route`/rest/api/3/issue/${key[t.id]}/assignee`, 'PUT', { accountId: playedBy(t.team, me, partner?.accountId) }).catch(() => null));
  // The keys go back to the page and come back with the next step: Jira's search index can lag a
  // few seconds behind new issues, so step 2 must not depend on finding them by search.
  return { step: 'issues', next: 'commitments', created: Object.values(key), links: links.length,
    partner: partner?.displayName ?? null, carry: { keys: key } };
}

// Step 2: the commitments (each quoted in a comment on its deliverable, as if captured from it)
// and two confirmed decisions.
async function seedCommitments(projectKey, me, D, carry) {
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

  const partner = (await demoPartner(projectKey, me))?.accountId ?? null;
  const now = new Date().toISOString();
  const earlier = (days) => new Date(Date.now() - days * 86_400_000).toISOString();
  await inBatches(COMMITMENTS.map((spec, order) => ({ spec, order })), 4, async ({ spec, order }) => {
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
    const source = await jira(route`/rest/api/3/issue/${key[spec.on]}/comment`, 'POST', { body: adf(`Agreed: ${statement}`) });
    await putCommitment({
      id: `cmt-${randomUUID()}`, type: 'commitment', projectKey, statement, providerTeam: spec.from, recipientTeam: spec.to,
      committedDate: D(spec.date), deliverableIssueKey: key[spec.on], dependentIssueKeys: spec.waits.map((w) => key[w]),
      ownerId: owner, criticality: spec.crit, ...(contact ? { escalationContactId: contact } : {}), risk: 'unknown', lifecycle: 'open',
      sourceRef: { kind: 'comment', issueKey: key[spec.on], id: String(source.id) }, capturedAt: earlier(4), capturedBy: recorder,
      history, ...extra, demo: true, seedOrder: order,
      ...(spec.confirmed
        ? { confirmation: 'confirmed', confirmedBy: owner, confirmedAt: now, authority: 'owner' }
        : { confirmation: 'proposed' }),
    });
  });

  const decision = (statement, rules) => ({
    id: `dec-${randomUUID()}`, type: 'decision', projectKey, statement, rules, status: 'active', revision: 1,
    confirmation: 'confirmed', confirmedBy: me, confirmedAt: now, authority: 'owner',
    ownerId: me, sourceRef: { kind: 'issue', issueKey: key.release }, capturedAt: now, demo: true,
  });
  for (const d of [
    decision('Billing changes reach customers only after the security review is approved.', [{
      ruleId: 'r1', effect: 'REQUIRE', actionType: 'CUSTOMER_RELEASE', scope: { component: 'billing' },
      condition: { field: 'securityReviewStatus', op: 'EQUALS', value: 'APPROVED' } }]),
    decision('Mock billing endpoints may be used for internal integration only.', [{
      ruleId: 'r1', effect: 'ALLOW_IF', actionType: 'USE_MOCK_ENDPOINTS', scope: { component: 'billing' },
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
