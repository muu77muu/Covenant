import { describe, it, expect } from 'vitest';
import { snapshotFrom, snapshotChanged, graphSignals, describeGraphSignal, graphTeamOf } from '../graphEvidence.js';
import { commitmentDocument, documentFingerprint, documentText, involvedPeople, OBJECT_TYPE } from '../graphDocument.js';
import { evaluateCommitment, describeReason } from '../risk.js';
import { teamsOf } from '../teams.js';
import { urgencyScore } from '../urgency.js';

const TODAY = '2026-12-21';
const base = {
  id: 'c1', projectKey: 'ORB', statement: 'Usage tables ready for billing', deliverableIssueKey: 'ORB-12',
  dependentIssueKeys: ['ORB-14'], committedDate: '2026-12-24', confirmation: 'confirmed', lifecycle: 'open',
  providerTeam: 'Backend developer', recipientTeam: 'Tech lead', ownerId: 'acc-owner', capturedBy: 'acc-pm',
  riskReasons: [], signals: [],
};
const ctx = (over = {}) => ({ source: 'teamwork_graph', configured: true, issueKey: 'ORB-12',
  owningTeams: [{ id: 'team-1', name: 'Backend developer' }],
  activity: { branches: 0, commits: 0, builds: 0, total: 0, truncated: false }, ...over });

describe('Teamwork Graph evidence (read side)', () => {
  it('saves a snapshot only when the graph is configured and returned something', () => {
    expect(snapshotFrom({ configured: false })).toBeNull();
    expect(snapshotFrom(ctx({ owningTeams: [], activity: null }))).toBeNull();
    const s = snapshotFrom(ctx(), `${TODAY}T08:00:00Z`);
    expect(s).toEqual({ at: `${TODAY}T08:00:00Z`, owningTeams: [{ id: 'team-1', name: 'Backend developer' }],
      activity: { branches: 0, commits: 0, builds: 0, total: 0 } });
  });

  it('re-saves when the evidence changes or the snapshot is 12 hours old, not on every view', () => {
    const prev = snapshotFrom(ctx(), `${TODAY}T08:00:00Z`);
    expect(snapshotChanged(prev, snapshotFrom(ctx(), `${TODAY}T09:00:00Z`), `${TODAY}T09:00:00Z`)).toBe(false);
    const moved = snapshotFrom(ctx({ activity: { branches: 1, commits: 2, builds: 0, total: 3 } }));
    expect(snapshotChanged(prev, moved, `${TODAY}T09:00:00Z`)).toBe(true);
    expect(snapshotChanged(prev, snapshotFrom(ctx()), `${TODAY}T21:00:00Z`)).toBe(true);
    expect(snapshotChanged(prev, null)).toBe(false);
  });

  it('flags a promise due within a week with no linked code', () => {
    const c = { ...base, graphEvidence: snapshotFrom(ctx(), `${TODAY}T08:00:00Z`) };
    expect(graphSignals(c, TODAY, 'Backend developer')).toEqual(['no_code_activity:3']);
    expect(describeGraphSignal('no_code_activity:3')).toMatch(/due in 3 days and no branch, commit or build/);
    // far away, delivered, unconfirmed or stale evidence: no flag
    expect(graphSignals({ ...c, committedDate: '2027-01-30' }, TODAY, 'Backend developer')).toEqual([]);
    expect(graphSignals({ ...c, lifecycle: 'fulfilled' }, TODAY, 'Backend developer')).toEqual([]);
    expect(graphSignals({ ...c, confirmation: 'proposed' }, TODAY, 'Backend developer')).toEqual([]);
    expect(graphSignals(c, '2026-12-28', 'Backend developer')).toEqual([]);
  });

  it('flags an owning team that differs from the promising team', () => {
    const c = { ...base, graphEvidence: snapshotFrom(ctx({ owningTeams: [{ id: 't9', name: 'Platform' }],
      activity: { branches: 1, commits: 4, builds: 1, total: 6 } }), `${TODAY}T08:00:00Z`) };
    expect(graphSignals(c, TODAY, 'Backend developer')).toEqual(['team_mismatch:Platform']);
    expect(describeReason('team_mismatch:Platform')).toBe('Teamwork Graph says Platform owns the work');
    expect(graphSignals(c, TODAY, 'platform')).toEqual([]);   // case does not matter
  });

  it('feeds the risk engine as signals only, and raises urgency', () => {
    const c = { ...base, graphEvidence: snapshotFrom(ctx(), `${TODAY}T08:00:00Z`) };
    const issue = { key: 'ORB-12', dueDate: '2026-12-23', statusCategory: 'indeterminate', updatedOn: TODAY };
    const r = evaluateCommitment(c, { 'ORB-12': { ...issue, blocks: [] } }, issue, TODAY);
    expect(r.risk).toBe('on_track');                  // never at risk on graph evidence alone
    expect(r.signals).toContain('no_code_activity:3');
    const withSignal = urgencyScore({ ...c, signals: r.signals }, TODAY).score;
    const without = urgencyScore({ ...c, signals: [] }, TODAY).score;
    expect(withSignal).toBeGreaterThan(without);
  });

  it('uses the graph owning team when nobody named the promising team', () => {
    const c = { ...base, providerTeam: null, graphEvidence: snapshotFrom(ctx({ owningTeams: [{ id: 't9', name: 'Platform' }] })) };
    expect(graphTeamOf(c)).toBe('Platform');
    expect(teamsOf(c).provider).toEqual({ name: 'Platform', known: true, source: 'Teamwork Graph' });
    expect(teamsOf(base).provider.source).toBe('set on commitment');
  });
});

describe('Teamwork Graph documents (write side)', () => {
  const now = `${TODAY}T10:00:00.000Z`;

  it('describes the promise in plain sentences for Rovo', () => {
    const text = documentText({ ...base, risk: 'at_risk', riskReasons: ['forecast_slip:2'],
      pendingChange: { newDate: '2026-12-28', oldDate: '2026-12-24', reason: 'CloudHost window' } });
    expect(text).toContain('Backend developer promised Tech lead: Usage tables ready for billing');
    expect(text).toContain('Status: at risk');
    expect(text).toContain('forecast is 2 day(s) after the committed date');
    expect(text).toContain('Work waiting on it: ORB-14');
    expect(text).toContain('new date 2026-12-28');
  });

  it('links the object to its Jira issues and shows it only to the people involved', () => {
    const doc = commitmentDocument({ ...base, confirmedBy: 'acc-owner' }, { siteUrl: 'https://x.atlassian.net/', now });
    expect(doc.id).toBe('covenant-commitment:c1');
    expect(doc.url).toBe('https://x.atlassian.net/browse/ORB-12');
    expect(doc.updateSequenceNumber).toBe(Date.parse(now));
    expect(doc.associations.set).toEqual([{ associationType: 'issueIdOrKeys', values: ['ORB-12', 'ORB-14'] }]);
    expect(doc.permissions[0].accessControls[0].principals).toEqual([
      { type: 'USER', id: 'acc-owner', atlassianAccountId: 'acc-owner' },
      { type: 'USER', id: 'acc-pm', atlassianAccountId: 'acc-pm' }]);
    expect(doc[OBJECT_TYPE].labels).toEqual(['covenant-promise', 'status-on_track', 'team-backend-developer', 'team-tech-lead']);
    expect(involvedPeople({ ...base, pendingChange: { proposedBy: 'acc-x' } })).toEqual(['acc-owner', 'acc-pm', 'acc-x']);
  });

  it('can be shared with the whole site instead', () => {
    const doc = commitmentDocument(base, { shareWithWorkspace: true, now });
    expect(doc.permissions[0].accessControls[0].principals).toEqual([{ type: 'ATLASSIAN_WORKSPACE' }]);
  });

  it('fingerprints what the object says, not when it was written', () => {
    const a = documentFingerprint(commitmentDocument(base, { now }));
    const b = documentFingerprint(commitmentDocument(base, { now: `${TODAY}T11:00:00.000Z` }));
    const c = documentFingerprint(commitmentDocument({ ...base, committedDate: '2026-12-30' }, { now }));
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});

describe('"Promised to me" filter', async () => {
  const { filterCommitments, activeFilterCount } = await import('../teams.js');
  it('keeps promises I recorded that someone else owns', () => {
    const list = [
      { ...base, id: 'a', ownerId: 'other', capturedBy: 'me' },
      { ...base, id: 'b', ownerId: 'me', capturedBy: 'me' },
      { ...base, id: 'c', ownerId: 'other', capturedBy: 'other' },
    ];
    expect(filterCommitments(list, { recordedBy: 'me' }, TODAY).map((c) => c.id)).toEqual(['a']);
    expect(activeFilterCount({ recordedBy: 'me' })).toBe(1);
  });
});
