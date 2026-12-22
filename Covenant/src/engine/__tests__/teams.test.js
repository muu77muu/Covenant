import { describe, it, expect } from 'vitest';
import { teamsOf, statusOf, chainsOf, buildTeamMap, mapForTeam } from '../teams.js';
import { urgencyScore } from '../urgency.js';

const c = (over) => ({ id: over.id, confirmation: 'confirmed', lifecycle: 'open', risk: 'on_track',
  impact: [], dependentIssueKeys: [], committedDate: '2026-12-20', ...over });

// Platform -> Payments (AUTH-1 blocks PAY-1), Payments -> Mobile (PAY-1 blocks MOB-1)
const platform = c({ id: 'p', providerTeam: 'Platform', recipientTeam: 'Payments', deliverableIssueKey: 'AUTH-1',
  dependentIssueKeys: ['PAY-1'], risk: 'at_risk', urgency: { score: 80, level: 'critical' }, committedDate: '2026-12-12' });
const payments = c({ id: 'y', providerTeam: 'Payments', recipientTeam: 'Mobile', deliverableIssueKey: 'PAY-1',
  impact: [{ issueKey: 'MOB-1', days: 2 }], urgency: { score: 30, level: 'medium' } });
const payments2 = c({ id: 'y2', providerTeam: ' payments ', recipientTeam: 'Mobile', deliverableIssueKey: 'PAY-2',
  lifecycle: 'breached', risk: 'at_risk', committedDate: '2026-12-01' });
const proposal = c({ id: 'x', confirmation: 'proposed', providerTeam: 'Web', recipientTeam: 'Mobile', deliverableIssueKey: 'WEB-1' });

describe('team resolution', () => {
  it('prefers the team set on the commitment, then the Jira Team field', () => {
    expect(teamsOf({ providerTeam: 'Payments', jiraProviderTeam: { name: 'Pay squad' } }).provider)
      .toMatchObject({ name: 'Payments', source: 'set on commitment' });
    expect(teamsOf({ jiraProviderTeam: { name: 'Pay squad' }, jiraRecipientTeam: { name: 'Mobile' } }))
      .toMatchObject({ provider: { name: 'Pay squad', source: 'Jira Team field' }, recipient: { name: 'Mobile' } });
    expect(teamsOf({}).provider).toMatchObject({ name: 'Unassigned team', known: false });
  });

  it('buckets status: proposed first, then breached beats at risk', () => {
    expect([proposal, payments2, platform, payments, c({ risk: 'unknown' }), c({ lifecycle: 'fulfilled' })].map(statusOf))
      .toEqual(['proposed', 'breached', 'at_risk', 'on_track', 'on_track', 'delivered']);   // no forecast yet: on track
  });
});

describe('team map', () => {
  const map = buildTeamMap([platform, payments, payments2, proposal]);

  it('groups commitments into provider -> recipient edges, case-insensitively; proposals included', () => {
    expect(map.edges.map((e) => `${e.from}->${e.to}`)).toEqual(['Platform->Payments', 'Payments->Mobile', 'Web->Mobile']);
    expect(map.edges[2].counts).toMatchObject({ total: 1, proposed: 1, at_risk: 0 });
    expect(map.edges[2].nextDue).toBeNull();   // a proposal has no committed date to chase yet
    const pm = map.edges.find((e) => e.from === 'Payments');
    expect(pm.counts).toMatchObject({ total: 2, on_track: 1, breached: 1 });
    expect(pm.nextDue).toBe('2026-12-01');
    expect(map.totals).toEqual({ commitments: 3, proposed: 1 });
  });

  it('totals what each team owes and is owed', () => {
    const payTeam = map.teams.find((t) => t.key === 'payments');
    expect(payTeam.owes.total).toBe(2);
    expect(payTeam.owed).toMatchObject({ total: 1, at_risk: 1 });
  });

  it('finds commitment chains through dependent issues and downstream impact', () => {
    expect(chainsOf([platform, payments]).map((ch) => `${ch.upstream.id}->${ch.downstream.id}`)).toEqual(['p->y']);
    expect(map.chains[0]).toMatchObject({ upstream: { team: 'Platform', status: 'at_risk' },
      downstream: { team: 'Payments', recipient: 'Mobile' }, viaIssueKey: 'PAY-1' });
  });

  it('filters the map to one team', () => {
    const part = mapForTeam(map, 'PAYMENTS');
    expect(part.owes).toHaveLength(1);
    expect(part.owed).toHaveLength(1);
    expect(part.chains).toHaveLength(1);
    expect(mapForTeam(map, 'Nobody').team).toBeNull();
  });
});

describe('upstream risk in urgency', () => {
  it('adds a factor when a commitment depends on an at-risk upstream commitment', () => {
    const base = { ...payments, upstream: [] };
    const withRisk = { ...payments, upstream: [{ team: 'Platform', status: 'at_risk' }] };
    const u = urgencyScore(withRisk, '2026-12-10');
    expect(u.score - urgencyScore(base, '2026-12-10').score).toBe(10);
    expect(u.factors).toContain('depends on an at-risk commitment from Platform');
  });
});

import { filterCommitments, activeFilterCount } from '../teams.js';
describe('filters', () => {
  const list = [platform, payments, payments2, proposal].map((x) => ({ ...x, projectKey: x.id === 'p' ? 'PLAT' : 'PAY' }));
  const ids = (f) => filterCommitments(list, f, '2026-12-10').map((c) => c.id);

  it('shows everything by default', () => { expect(ids({})).toEqual(['p', 'y', 'y2', 'x']); });
  it('filters by team on either side, case-insensitively', () => {
    expect(ids({ team: 'payments' })).toEqual(['p', 'y', 'y2']);
    expect(ids({ team: 'Mobile' })).toEqual(['y', 'y2', 'x']);
  });
  it('filters by status, urgency, project and proposals', () => {
    expect(ids({ statuses: ['at_risk', 'breached'] })).toEqual(['p', 'y2']);
    expect(ids({ minUrgency: 'medium' })).toEqual(['p', 'y']);
    expect(ids({ project: 'PLAT' })).toEqual(['p']);
    expect(ids({ includeProposed: false })).toEqual(['p', 'y', 'y2']);
  });
  it('hides delivered promises when asked', () => {
    const withDone = [...list, { ...platform, id: 'd', lifecycle: 'fulfilled' }];
    const show = (f) => filterCommitments(withDone, f, '2026-12-10').map((c) => c.id);
    expect(show({})).toContain('d');
    expect(show({ includeDelivered: false })).not.toContain('d');
    expect(activeFilterCount({ includeDelivered: false })).toBe(1);
  });
  it('filters by due window and overdue', () => {
    expect(ids({ due: 'overdue' })).toEqual(['y2']);
    expect(ids({ due: '7' })).toEqual(['p', 'y2']);
  });
  it('searches statement, issue keys and team names', () => {
    expect(ids({ search: 'auth-1' })).toEqual(['p']);
    expect(ids({ search: 'web' })).toEqual(['x']);
  });
  it('counts active filters', () => {
    expect(activeFilterCount({})).toBe(0);
    expect(activeFilterCount({ team: 'X', statuses: ['at_risk'], includeProposed: false })).toBe(3);
  });
});

describe('loops (circular promises)', () => {
  const p = (id, from, to) => ({ id, providerTeam: from, recipientTeam: to, confirmation: 'confirmed', lifecycle: 'open', risk: 'on_track' });
  it('finds each loop once, in arrow order, with its promises; ignores chains', async () => {
    const { teamLoops, filterCommitments } = await import('../teams.js');
    const list = [p('1', 'A', 'B'), p('2', 'B', 'C'), p('3', 'C', 'A'), p('4', 'C', 'D'), p('5', 'X', 'Y'), p('6', 'Y', 'X')];
    const loops = teamLoops(list);
    expect(loops.map((l) => l.title).sort()).toEqual(['A → B → C → A', 'X → Y → X']);
    expect(loops.find((l) => l.names.includes('A')).commitmentIds.sort()).toEqual(['1', '2', '3']);
    expect(filterCommitments(list, { inLoop: true }).map((c) => c.id).sort()).toEqual(['1', '2', '3', '5', '6']);
  });
});
