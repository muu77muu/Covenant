import { describe, it, expect, vi } from 'vitest';

// The seed module talks to Jira and storage; only its scenario data is under test here.
vi.mock('@forge/api', () => ({ default: {}, route: () => '' }));
vi.mock('../../adapters/store.js', () => ({}));
vi.mock('../../triggers/evaluate.js', () => ({}));

const { SCENARIO, castFor, playedBy, PARTNER_ROLES } = await import('../seed.js');
const { mayDecide } = await import('../../engine/changes.js');
const { TASKS, EVIDENCE, COMMITMENTS } = SCENARIO;
const ids = new Set(TASKS.map((t) => t.id));

describe('demo scenario', () => {
  it('has 20 tasks with unique ids and summaries', () => {
    expect(TASKS).toHaveLength(20);
    expect(ids.size).toBe(20);
    expect(new Set(TASKS.map((t) => t.summary)).size).toBe(20);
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
      const upstream = COMMITMENTS.findIndex((u) => u.waits.includes(c.on));
      if (upstream >= 0) expect(upstream, `${c.on} after its upstream`).toBeLessThan(i);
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
  it('has eight roles inside the team, each doing varied work', () => {
    const outside = /\((hosting provider|customer|v3\.0 launch)\)/;
    const roles = [...new Set(TASKS.map((t) => t.team))].filter((t) => !outside.test(t));
    expect(roles).toHaveLength(8);
    // most roles carry more than one task, mixing upkeep and feature work where it fits
    expect(roles.filter((r) => TASKS.filter((t) => t.team === r).length > 1).length).toBeGreaterThanOrEqual(7);
  });

  it('has exactly one loop (backend developer <-> tech lead), drawn in a frame, with no backward arrows', async () => {
    const { graphModel, layoutGraph } = await import('../../engine/graphLayout.js');
    const commitments = COMMITMENTS.map((c, i) => ({ id: `c${i}`, confirmation: 'confirmed', lifecycle: 'open', risk: 'on_track',
      providerTeam: c.from, recipientTeam: c.to, deliverableIssueKey: c.on, dependentIssueKeys: c.waits,
      statement: '', committedDate: '2026-12-21', urgency: { level: 'none', score: 0 } }));
    const g = layoutGraph(graphModel(commitments));
    expect(g.groups.map((gr) => [...gr.names].sort())).toEqual([['Backend developer', 'Tech lead']]);
    expect(g.edges.filter((e) => e.back)).toHaveLength(0);
    expect(Math.max(...g.nodes.map((n) => n.layer))).toBeLessThanOrEqual(6);
  });
});

describe('demo suggestions and renegotiation', () => {
  it('leaves four hand-offs between roles without a promise, for the Suggestions tab', async () => {
    const { suggestCommitments } = await import('../../engine/suggest.js');
    const { teamSlug } = await import('../../engine/teams.js');
    const issues = TASKS.map((t) => ({ key: t.id, summary: t.summary, projectKey: 'D', labels: [`team-${teamSlug(t.team)}`], blocks: t.blocks }));
    const commitments = COMMITMENTS.map((c, i) => ({ id: `c${i}`, providerTeam: c.from, recipientTeam: c.to,
      deliverableIssueKey: c.on, dependentIssueKeys: c.waits }));
    expect(suggestCommitments(issues, commitments).map((s) => s.id).sort())
      .toEqual(['dash>qav3', 'docs>announce', 'rating>qav3', 'spec>design']);
  });

  it('has three pending changes, one earlier date move and one low-confidence promise', () => {
    expect(COMMITMENTS.filter((c) => c.propose).map((c) => c.on)).toEqual(['design', 'qahot', 'pg']);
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
    expect(playedBy('Tech lead', ME, YOU)).toBe(ME);
    expect(playedBy('QA engineer', ME, null)).toBe(ME);
  });

  it('gives each person promises of their own, promises made to them, a change to answer and a proposal to confirm', () => {
    const list = cast(YOU);
    for (const [who, other] of [[ME, YOU], [YOU, ME]]) {
      expect(list.some((c) => c.ownerId === who), `${who} owns`).toBe(true);
      expect(list.some((c) => c.capturedBy === who && c.ownerId === other), `${who} is promised to`).toBe(true);
      // without admin rights, so the two-sided rule decides
      expect(list.some((c) => c.pendingChange && mayDecide(c, who, false)), `${who} decides a change`).toBe(true);
      expect(list.some((c) => c.confirmation === 'proposed' && c.ownerId === who), `${who} confirms`).toBe(true);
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
  it('accepting QA\'s or the tech lead\'s proposed date moves the promises waiting on it', async () => {
    const { planCascade } = await import('../../engine/cascade.js');
    const est = Object.fromEntries(TASKS.map((t) => [t.id, t.est ? parseInt(t.est, 10) : null]));
    const base = '2026-12-22';
    const day = (n) => new Date(Date.parse(`${base}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
    const list = COMMITMENTS.map((c) => ({ id: c.on, projectKey: 'ORB', deliverableIssueKey: c.on, dependentIssueKeys: c.waits,
      committedDate: day(c.date), confirmation: c.confirmed ? 'confirmed' : 'proposed', lifecycle: 'open',
      remainingDays: est[c.on], providerTeam: c.from, recipientTeam: c.to, statement: '' }));
    const moved = (on) => planCascade(list, on, day(COMMITMENTS.find((c) => c.on === on).propose.date), { isAdmin: () => true })
      .promises.map((p) => p.id);
    expect(moved('qahot')).toEqual(['hotfix', 'verify']);
    expect(moved('pg').length).toBeGreaterThan(0);
  });
});
