import { describe, it, expect, vi } from 'vitest';

// The seed module talks to Jira and storage; only its scenario data is under test here.
vi.mock('@forge/api', () => ({ default: {}, route: () => '' }));
vi.mock('../../adapters/store.js', () => ({}));
vi.mock('../../triggers/evaluate.js', () => ({}));

const { SCENARIO, castFor, playedBy, PARTNER_ROLES } = await import('../seed.js');
const { mayDecide } = await import('../../engine/changes.js');
const { evaluateCommitment } = await import('../../engine/risk.js');
const { urgencyScore } = await import('../../engine/urgency.js');
const { statusOf, teamSlug } = await import('../../engine/teams.js');
const { graphModel, layoutGraph, taskModel } = await import('../../engine/graphLayout.js');
const { suggestCommitments } = await import('../../engine/suggest.js');
const { TASKS, EVIDENCE, COMMITMENTS } = SCENARIO;
const ids = new Set(TASKS.map((t) => t.id));

const TODAY = '2026-12-22';
const day = (n) => new Date(Date.parse(`${TODAY}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const NOW = `${TODAY}T09:00:00.000Z`;

// The scenario as the seed loads and scores it: Jira as it looks after step 1, then each commitment
// evaluated in seed order with the same engine functions reevaluate() uses (no cascade, so each one
// sees the statuses of the promises listed before it).
const graph = Object.fromEntries(TASKS.map((t) => [t.id, {
  key: t.id, dueDate: day(t.due), remainingDays: t.est ? parseInt(t.est, 10) : null, blocks: t.blocks,
  resolvedOn: t.done ? TODAY : null, statusCategory: t.done ? 'done' : 'indeterminate', updatedOn: TODAY, releases: [],
}]));
function scored() {
  const out = [];
  COMMITMENTS.forEach((spec, i) => {
    const c = {
      id: `c${i}`, providerTeam: spec.from, recipientTeam: spec.to, deliverableIssueKey: spec.on, dependentIssueKeys: spec.waits,
      committedDate: day(spec.date), criticality: spec.crit, confirmation: spec.confirmed ? 'confirmed' : 'proposed',
      lifecycle: 'open', statement: spec.text(day), history: [],
    };
    if (spec.moved) c.history.push({ type: 'change_accepted', fromDate: day(spec.moved.from), toDate: day(spec.date) });
    if (spec.propose) c.pendingChange = { oldDate: day(spec.date), newDate: day(spec.propose.date) };
    if (spec.confidence) Object.assign(c, { confidence: spec.confidence.level, confidenceUpdatedAt: NOW });
    const r = evaluateCommitment(c, graph, graph[spec.on], TODAY);
    Object.assign(c, { risk: r.risk, riskReasons: r.reasons, impact: r.impact, signals: r.signals ?? [], lifecycle: r.lifecycle ?? c.lifecycle });
    c.upstream = out.filter((u) => u.confirmation === 'confirmed' && u.deliverableIssueKey !== c.deliverableIssueKey
      && u.dependentIssueKeys.includes(c.deliverableIssueKey)).map((u) => ({ team: u.providerTeam, status: statusOf(u) }));
    c.urgency = urgencyScore(c, TODAY);
    out.push(c);
  });
  return out;
}
const list = scored();
const tasks = Object.fromEntries(TASKS.map((t) => [t.id, { summary: t.summary, dueDate: day(t.due), resolved: Boolean(t.done),
  blocks: t.blocks, labels: [`team-${teamSlug(t.team)}`] }]));

describe('demo scenario', () => {
  it('has 20 tasks with unique ids and summaries, and 18 commitments', () => {
    expect(TASKS).toHaveLength(20);
    expect(ids.size).toBe(20);
    expect(new Set(TASKS.map((t) => t.summary)).size).toBe(20);
    expect(COMMITMENTS).toHaveLength(18);
  });

  it('only refers to tasks that exist', () => {
    for (const t of TASKS) for (const b of t.blocks) expect(ids.has(b), `${t.id} blocks ${b}`).toBe(true);
    for (const [id] of EVIDENCE) expect(ids.has(id), id).toBe(true);
    for (const c of COMMITMENTS) {
      expect(ids.has(c.on), c.on).toBe(true);
      for (const w of c.waits) expect(ids.has(w), w).toBe(true);
    }
  });

  it('lists commitments upstream first, so scoring sees the risk they depend on', () => {
    // A commitment whose deliverable waits on another commitment must come after it.
    COMMITMENTS.forEach((c, i) => {
      COMMITMENTS.forEach((u, j) => { if (u.waits.includes(c.on)) expect(j, `${c.on} after ${u.on}`).toBeLessThan(i); });
    });
  });

  it('mixes feature work and maintenance, with each commitment owned by the deliverable\'s team', () => {
    const team = Object.fromEntries(TASKS.map((t) => [t.id, t.team]));
    for (const c of COMMITMENTS) expect(c.from, c.on).toBe(team[c.on]);
    expect(TASKS.some((t) => t.summary.startsWith('[v2.x]'))).toBe(true);
    expect(TASKS.some((t) => t.summary.startsWith('[v3.0]'))).toBe(true);
  });
});

describe('demo team map', () => {
  it('has six roles inside the team, each with more than one task', () => {
    const outside = /\((hosting provider|customer|v3\.0 launch)\)/;
    const roles = [...new Set(TASKS.map((t) => t.team))].filter((t) => !outside.test(t));
    expect(roles).toHaveLength(6);
    for (const r of roles) expect(TASKS.filter((t) => t.team === r).length, r).toBeGreaterThan(1);
  });

  it('has exactly one loop (product manager <-> backend developer), drawn in a frame, with no backward arrows', () => {
    const g = layoutGraph(graphModel(list));
    expect(g.groups.map((gr) => [...gr.names].sort())).toEqual([['Backend developer', 'Product manager']]);
    expect(g.edges.filter((e) => e.back)).toHaveLength(0);
  });

  it('shows every status and warning of the legend', () => {
    const model = graphModel(list);
    const strands = model.edges.flatMap((e) => e.strands);
    const statuses = new Set(strands.map((s) => s.status));
    for (const s of ['critical', 'at_risk', 'on_track', 'proposed', 'delivered']) expect(statuses.has(s), s).toBe(true);
    // critical both ways: a breached promise, and one at risk with critical urgency
    expect(list.some((c) => statusOf(c) === 'breached')).toBe(true);
    expect(list.some((c) => statusOf(c) === 'at_risk' && c.urgency.level === 'critical')).toBe(true);
    // red circle and orange triangle on boxes
    expect(model.nodes.some((n) => n.critical > 0)).toBe(true);
    expect(model.nodes.some((n) => n.atRisk > 0)).toBe(true);
    // bold arrows, a plain number and an orange number
    expect(model.edges.some((e) => ['high', 'critical'].includes(e.hotLevel))).toBe(true);
    expect(strands.some((s) => s.count > 1 && ['on_track', 'proposed', 'delivered'].includes(s.status)), 'plain number').toBe(true);
    expect(strands.some((s) => s.count > 1 && ['at_risk', 'critical'].includes(s.status)), 'orange number').toBe(true);
  });

  it('shows the kinds of link on the task map: no promise, no promise and late, filtered out, and none inside one role', () => {
    const kinds = (m) => m.edges.filter((e) => !e.total).map((e) => `${e.from}>${e.to}:${e.status}`).sort();
    // Only the two gaps have no promise: no link is a step inside one role.
    expect(kinds(taskModel(list, tasks, TODAY))).toEqual(['rating>qav3:late', 'sdk>qahot:link']);
    // Filter down to the backend developer's promises: QA's hotfix sign-off is then hidden, but still promised.
    const backend = list.filter((c) => c.providerTeam === 'Backend developer');
    expect(kinds(taskModel(backend, tasks, TODAY, { context: list }))).toContain('qahot>hotfix:filtered');
  });
});

describe('demo suggestions and renegotiation', () => {
  it('leaves exactly two hand-offs between roles without a promise', () => {
    const issues = TASKS.map((t) => ({ key: t.id, summary: t.summary, projectKey: 'D', labels: [`team-${teamSlug(t.team)}`],
      blocks: t.blocks, resolved: Boolean(t.done) }));
    const commitments = COMMITMENTS.map((c, i) => ({ id: `c${i}`, providerTeam: c.from, recipientTeam: c.to,
      deliverableIssueKey: c.on, dependentIssueKeys: c.waits }));
    expect(suggestCommitments(issues, commitments).map((s) => s.id).sort()).toEqual(['rating>qav3', 'sdk>qahot']);
  });

  it('has three pending changes, one earlier date move and one low-confidence promise', () => {
    expect(COMMITMENTS.filter((c) => c.propose).map((c) => c.on)).toEqual(['window', 'schema', 'qav3']);
    expect(COMMITMENTS.filter((c) => c.moved).map((c) => c.on)).toEqual(['proto']);
    expect(COMMITMENTS.filter((c) => c.confidence?.level === 'low').map((c) => c.on)).toEqual(['qav3']);
    for (const c of COMMITMENTS.filter((x) => x.propose)) expect(c.propose.date).toBeGreaterThan(c.date);
  });
});

describe('demo with two people', () => {
  const ME = 'acc-me';
  const YOU = 'acc-you';
  // The commitments as the seed stores them: owner, recorder, pending change by the owner.
  const cast = (partner) => COMMITMENTS.map((spec) => {
    const { owner, recorder, contact } = castFor(spec, ME, partner);
    return { spec, ownerId: owner, capturedBy: recorder, escalationContactId: contact,
      confirmation: spec.confirmed ? 'confirmed' : 'proposed',
      pendingChange: spec.propose ? { proposedBy: owner } : null };
  });

  it('gives the second person the QA, frontend and support roles', () => {
    expect(PARTNER_ROLES).toEqual(['QA engineer', 'Frontend developer', 'Support engineer']);
    expect(playedBy('QA engineer', ME, YOU)).toBe(YOU);
    expect(playedBy('DevOps engineer', ME, YOU)).toBe(ME);
    expect(playedBy('QA engineer', ME, null)).toBe(ME);
  });

  it('gives each person promises of their own, promises made to them, a change to answer and a proposal to confirm', () => {
    const people = cast(YOU);
    for (const [who, other] of [[ME, YOU], [YOU, ME]]) {
      expect(people.some((c) => c.ownerId === who), `${who} owns`).toBe(true);
      expect(people.some((c) => c.capturedBy === who && c.ownerId === other), `${who} is promised to`).toBe(true);
      // without admin rights, so the two-sided rule decides
      expect(people.some((c) => c.pendingChange && mayDecide(c, who, false)), `${who} decides a change`).toBe(true);
      expect(people.some((c) => c.confirmation === 'proposed' && c.ownerId === who), `${who} confirms`).toBe(true);
    }
  });

  it('sends critical escalations to the other person, and plays every role alone without a second person', () => {
    const two = cast(YOU).filter((c) => c.spec.crit === 'critical');
    for (const c of two) expect(c.escalationContactId).toBe(c.ownerId === ME ? YOU : ME);
    const alone = cast(null);
    expect(alone.every((c) => c.ownerId === ME && c.capturedBy === ME && !c.escalationContactId)).toBe(true);
  });
});

describe('demo knock-on changes', () => {
  it('accepting QA\'s or the backend developer\'s proposed date moves the promises waiting on it', async () => {
    const { planCascade } = await import('../../engine/cascade.js');
    const est = Object.fromEntries(TASKS.map((t) => [t.id, t.est ? parseInt(t.est, 10) : null]));
    const plan = COMMITMENTS.map((c) => ({ id: c.on, projectKey: 'ORB', deliverableIssueKey: c.on, dependentIssueKeys: c.waits,
      committedDate: day(c.date), confirmation: c.confirmed ? 'confirmed' : 'proposed', lifecycle: c.on === 'pdf' ? 'fulfilled' : 'open',
      remainingDays: est[c.on], providerTeam: c.from, recipientTeam: c.to, statement: '' }));
    const moved = (on) => planCascade(plan, on, day(COMMITMENTS.find((c) => c.on === on).propose.date), { isAdmin: () => true })
      .promises.map((p) => p.id);
    expect(moved('qav3')).toEqual(['release']);
    expect(moved('schema')).toEqual(['dash', 'qav3', 'release']);
  });
});
