import { describe, it, expect } from 'vitest';
import { validateChange, mayPropose, mayDecide, proposeChange, decideChange } from '../changes.js';
import { slipCount, describeEvent, logEvent, HISTORY_LIMIT } from '../history.js';
import { evaluateCommitment, progressSignals } from '../risk.js';
import { urgencyScore, escalationsDue } from '../urgency.js';
import { slipImpact } from '../impact.js';
import { suggestCommitments } from '../suggest.js';
import { teamLoops, loopWayOut, overloadedTeams, filterCommitments } from '../teams.js';

const TODAY = '2026-12-21';
const base = (over = {}) => ({ id: 'c1', confirmation: 'confirmed', lifecycle: 'open', risk: 'on_track', statement: 'Ship X',
  committedDate: '2026-12-28', ownerId: 'owner', capturedBy: 'asker', projectKey: 'P', deliverableIssueKey: 'P-1',
  dependentIssueKeys: [], criticality: 'normal', ...over });

describe('renegotiation', () => {
  it('needs a reason and an actual change', () => {
    expect(validateChange(base(), { newDate: '2026-12-30' })).toContain('Say why the promise has to change, so the other side can decide.');
    expect(validateChange(base(), { reason: 'x' })).toContain('Give a new date, new wording, or both.');
    expect(validateChange(base(), { newDate: '2026-12-28', reason: 'x' })).toContain('The new date is the same as the current one.');
    expect(validateChange(base(), { newDate: '2026-12-30', reason: 'CloudHost moved' })).toEqual([]);
  });

  it('lets either side propose, and only the other side (or an admin) decide', () => {
    const c = base();
    expect(mayPropose(c, 'owner', false)).toBe(true);
    expect(mayPropose(c, 'asker', false)).toBe(true);
    expect(mayPropose(c, 'stranger', false)).toBe(false);
    proposeChange(c, { newDate: '2027-01-04', reason: 'window moved' }, 'owner', '2026-12-21T10:00:00Z');
    expect(mayDecide(c, 'owner', false)).toBe(false);        // the proposer
    expect(mayDecide(c, 'asker', false)).toBe(true);         // the other side
    expect(mayDecide(c, 'stranger', true)).toBe(true);       // project admin
    expect(validateChange(c, { newDate: '2027-01-05', reason: 'again' })).toContain('A change is already waiting for an answer. Accept or reject it first.');
  });

  it('keeps the date until accepted, then moves it and counts the slip', () => {
    const c = base({ forecastDate: '2026-12-29', forecastSource: 'owner' });
    proposeChange(c, { newDate: '2027-01-04', reason: 'window moved' }, 'owner');
    expect(c.committedDate).toBe('2026-12-28');
    decideChange(c, { accept: true }, 'asker', 'requester');
    expect(c.committedDate).toBe('2027-01-04');
    expect(c.pendingChange).toBeUndefined();
    expect(c.forecastDate).toBeUndefined();                  // a forecast for the old date is dropped
    expect(slipCount(c)).toBe(1);
    expect(c.history.map((h) => h.type)).toEqual(['change_proposed', 'change_accepted']);
    expect(describeEvent(c.history[1])).toContain('2026-12-28 → 2027-01-04');
  });

  it('a rejected change leaves the promise as it was', () => {
    const c = base();
    proposeChange(c, { newStatement: 'Ship X without exports', reason: 'scope' }, 'asker');
    decideChange(c, { accept: false, note: 'exports are needed' }, 'owner', 'owner');
    expect(c.statement).toBe('Ship X');
    expect(c.history.at(-1)).toMatchObject({ type: 'change_rejected', note: 'exports are needed' });
  });

  it('caps the history', () => {
    const c = base();
    for (let i = 0; i < HISTORY_LIMIT + 5; i += 1) logEvent(c, 'status', { from: 'on_track', to: 'at_risk' });
    expect(c.history).toHaveLength(HISTORY_LIMIT);
  });
});

describe('progress signals', () => {
  const issue = (over = {}) => ({ key: 'P-1', dueDate: '2026-12-27', blocks: [], remainingDays: null, statusCategory: 'indeterminate',
    updatedOn: TODAY, ...over });

  it('low owner confidence makes a promise at risk before any date slips', () => {
    const c = base({ confidence: 'low', confidenceUpdatedAt: '2026-12-20T09:00:00Z' });
    const r = evaluateCommitment(c, { 'P-1': issue() }, issue(), TODAY);
    expect(r.risk).toBe('at_risk');
    expect(r.reasons).toContain('low_confidence');
  });

  it('old confidence stops counting after a week', () => {
    const c = base({ confidence: 'low', confidenceUpdatedAt: '2026-12-01T09:00:00Z' });
    expect(progressSignals(c, issue(), TODAY).risks).toEqual([]);
  });

  it('flags more estimated work than days left', () => {
    const c = base({ committedDate: '2026-12-23' });
    expect(progressSignals(c, issue({ remainingDays: 4 }), TODAY).risks).toEqual(['not_enough_time:4:2']);
  });

  it('a quiet issue is a signal, not a risk, and nudges the owner once', () => {
    const c = base();
    const r = evaluateCommitment(c, { 'P-1': issue({ updatedOn: '2026-12-10' }) }, issue({ updatedOn: '2026-12-10' }), TODAY);
    expect(r.risk).toBe('on_track');
    expect(r.signals).toEqual(['stale:11']);
    const evaluated = { ...c, ...r, riskReasons: r.reasons, issueUpdatedOn: '2026-12-10' };
    expect(urgencyScore(evaluated, TODAY).factors).toContain('no update on the issue for 11 days');
    const due = escalationsDue(evaluated, TODAY, Date.parse(`${TODAY}T12:00:00Z`));
    expect(due.map((e) => e.kind)).toContain('stale_nudge');
    expect(escalationsDue({ ...evaluated, escalations: { 'stale:2026-12-10': 'x' } }, TODAY, Date.now()).map((e) => e.kind))
      .not.toContain('stale_nudge');
  });
});

describe('what if it slips', () => {
  // A (P-1) blocks B (P-2) blocks C (P-3); D (P-4) has slack.
  const list = [
    base({ id: 'a', deliverableIssueKey: 'P-1', dependentIssueKeys: ['P-2'], committedDate: '2026-12-22', providerTeam: 'T1', recipientTeam: 'T2' }),
    base({ id: 'b', deliverableIssueKey: 'P-2', dependentIssueKeys: ['P-3'], committedDate: '2026-12-24', remainingDays: 2,
      providerTeam: 'T2', recipientTeam: 'T3', criticality: 'high', releases: [{ name: 'v3.0', releaseDate: '2026-12-25' }] }),
    base({ id: 'c', deliverableIssueKey: 'P-3', committedDate: '2026-12-26', remainingDays: 1, providerTeam: 'T3', recipientTeam: 'Customers' }),
    base({ id: 'd', deliverableIssueKey: 'P-4', dependentIssueKeys: [], committedDate: '2027-01-30', providerTeam: 'T4', recipientTeam: 'T2' }),
  ];

  it('moves every promise downstream that runs out of slack, and the releases they ship in', () => {
    const r = slipImpact(list, 'a', 3);
    expect(r.root.newDate).toBe('2026-12-25');
    expect(r.affected.map((x) => [x.id, x.newDate, x.lateBy])).toEqual([['b', '2026-12-27', 3], ['c', '2026-12-28', 2]]);
    expect(r.highStakes).toBe(1);
    expect(r.releases).toEqual([{ name: 'v3.0', releaseDate: '2026-12-25', lateBy: 2, via: 'P-2' }]);
  });

  it('a small slip absorbed by slack moves nothing', () => {
    expect(slipImpact(list, 'd', 2).affected).toEqual([]);
    expect(slipImpact(list, 'a', 0).affected).toEqual([]);
  });

  it('survives a loop of promises', () => {
    const loop = [
      base({ id: 'x', deliverableIssueKey: 'P-1', dependentIssueKeys: ['P-2'], committedDate: '2026-12-22' }),
      base({ id: 'y', deliverableIssueKey: 'P-2', dependentIssueKeys: ['P-1'], committedDate: '2026-12-23' }),
    ];
    expect(slipImpact(loop, 'x', 5).affected.map((a) => a.id)).toEqual(['y']);
  });
});

describe('suggested promises', () => {
  const issues = [
    { key: 'P-1', summary: 'API', dueDate: '2026-12-24', projectKey: 'P', team: 'Platform', blocks: ['P-2', 'P-3', 'P-4'] },
    { key: 'P-2', summary: 'UI', dueDate: '2026-12-28', projectKey: 'P', team: 'Web', blocks: [] },
    { key: 'P-3', summary: 'Docs', projectKey: 'P', team: 'Platform', blocks: [] },               // same team: internal step
    { key: 'P-4', summary: 'Mobile', projectKey: 'P', team: 'Mobile', blocks: [] },
  ];

  it('suggests uncovered Blocks links between different teams, soonest first', () => {
    const s = suggestCommitments(issues, []);
    expect(s.map((x) => x.id)).toEqual(['P-1>P-2', 'P-1>P-4']);
    expect(s[0]).toMatchObject({ providerTeam: 'Platform', recipientTeam: 'Web', suggestedDate: '2026-12-24', why: 'Platform blocks Web' });
  });

  it('skips links a promise already covers and links someone dismissed', () => {
    const covered = [base({ deliverableIssueKey: 'P-1', dependentIssueKeys: ['P-2'] })];
    expect(suggestCommitments(issues, covered, ['P-1>P-4'])).toEqual([]);
  });

  it('reads teams from team-<name> labels and falls back to different assignees', () => {
    const known = [base({ providerTeam: 'Backend developer', recipientTeam: 'QA engineer' })];
    const labelled = [
      { key: 'A-1', summary: 'a', projectKey: 'A', labels: ['team-backend-developer'], blocks: ['A-2'] },
      { key: 'A-2', summary: 'b', projectKey: 'A', labels: ['team-qa-engineer'], blocks: [] },
      { key: 'A-3', summary: 'c', projectKey: 'A', assignee: { accountId: 'u1', displayName: 'Ana' }, blocks: ['A-4'] },
      { key: 'A-4', summary: 'd', projectKey: 'A', assignee: { accountId: 'u2', displayName: 'Bo' }, blocks: [] },
    ];
    const s = suggestCommitments(labelled, known);
    expect(s.map((x) => x.why)).toEqual(['Backend developer blocks QA engineer', 'different assignees, and Jira names no role for either task']);
    expect(s[1].statement).not.toMatch(/Ana|Bo\b/);   // a role is never replaced by a person's name
  });

  it('names generic roles from team labels before any promise uses them, never the assignees', () => {
    const who = (id) => ({ accountId: id, displayName: id });
    const issues = [
      { key: 'A-1', summary: 'a', projectKey: 'A', labels: ['team-frontend-developer'], assignee: who('MuuMuu'), blocks: ['A-2'] },
      { key: 'A-2', summary: 'b', projectKey: 'A', labels: ['team-qa-engineer'], assignee: who('muumuu'), blocks: ['A-3'] },
      { key: 'A-3', summary: 'c', projectKey: 'A', labels: ['team-data-platform'], assignee: who('MuuMuu'), blocks: [] },
    ];
    const s = suggestCommitments(issues, []);
    expect(s.map((x) => [x.providerTeam, x.recipientTeam])).toEqual([['Frontend developer', 'QA engineer'], ['QA engineer', 'Data platform']]);
    expect(s.map((x) => x.why).join(' ')).not.toMatch(/muumuu/i);
  });
});

describe('loops and overload', () => {
  const c = (id, from, to, crit = 'normal', date = '2026-12-28', status = {}) =>
    base({ id, providerTeam: from, recipientTeam: to, criticality: crit, committedDate: date, ...status });

  it('proposes the cheapest arrow to re-plan that breaks the loop', () => {
    const list = [c('1', 'BE', 'TL', 'high'), c('2', 'TL', 'BE', 'high'), c('3', 'TL', 'BE', 'high')];
    const [loop] = teamLoops(list);
    const w = loopWayOut(loop, list);
    expect([w.from, w.to, w.breaks, w.commitmentIds]).toEqual(['BE', 'TL', true, ['1']]);
    expect(w.text).toContain('from BE to TL');
  });

  it('flags a team with many promises due soon and some slipping', () => {
    const list = [
      c('1', 'BE', 'QA', 'normal', '2026-12-20', { lifecycle: 'breached', risk: 'at_risk' }),
      c('2', 'BE', 'TL', 'normal', '2026-12-24', { risk: 'at_risk' }),
      c('3', 'BE', 'FE', 'normal', '2026-12-30'),
      c('4', 'FE', 'QA', 'normal', '2026-12-24'), c('5', 'FE', 'QA', 'normal', '2026-12-25'), c('6', 'FE', 'QA', 'normal', '2026-12-26'),
    ];
    expect(overloadedTeams(list, TODAY).map((t) => [t.team, t.dueSoon, t.troubled])).toEqual([['BE', 3, 2]]);
  });

  it('filters "my promises" and "change waiting"', () => {
    const list = [base({ id: 'm' }), base({ id: 'o', ownerId: 'other', pendingChange: { newDate: '2027-01-01' } })];
    expect(filterCommitments(list, { owner: 'owner' }, TODAY).map((x) => x.id)).toEqual(['m']);
    expect(filterCommitments(list, { changePending: true }, TODAY).map((x) => x.id)).toEqual(['o']);
  });
});
