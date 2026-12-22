import { describe, it, expect } from 'vitest';
import { planCascade } from '../cascade.js';

// A chain of three promises: A's deliverable blocks B's, B's blocks C's.
//   A  X-1 due 01-10  (Backend -> Tech lead), waiting issue X-2
//   B  X-2 due 01-12  (Tech lead -> Frontend), 2 days of work left, waiting issue X-3
//   C  X-3 due 01-13  (Frontend -> QA), 1 day left
const mk = (id, key, date, waits, over = {}) => ({
  id, projectKey: 'X', deliverableIssueKey: key, dependentIssueKeys: waits, committedDate: date,
  confirmation: 'confirmed', lifecycle: 'open', statement: `promise ${id}`, ownerId: `own-${id}`, capturedBy: `rec-${id}`,
  providerTeam: `P${id}`, recipientTeam: `R${id}`, remainingDays: 1, ...over,
});
const chain = () => [
  mk('A', 'X-1', '2027-01-10', ['X-2']),
  mk('B', 'X-2', '2027-01-12', ['X-3'], { remainingDays: 2 }),
  mk('C', 'X-3', '2027-01-13', [], { releases: [{ name: 'v3.0', releaseDate: '2027-01-14' }] }),
];

describe('knock-on changes of a new date', () => {
  it('moves every promise that no longer fits, down the chain', () => {
    const plan = planCascade(chain(), 'A', '2027-01-12', { me: 'rec-A' });
    expect(plan.root).toMatchObject({ oldDate: '2027-01-10', newDate: '2027-01-12', movesBy: 2 });
    // B needs 2 days after A lands on the 12th -> 14th; C needs 1 day after B -> 15th
    expect(plan.promises.map((p) => [p.id, p.oldDate, p.newDate, p.via])).toEqual([
      ['B', '2027-01-12', '2027-01-14', 'X-1'],
      ['C', '2027-01-13', '2027-01-15', 'X-2'],
    ]);
    expect(plan.releases).toEqual([{ name: 'v3.0', releaseDate: '2027-01-14', lateBy: 1, via: 'X-3' }]);
  });

  it('stops where a promise has enough slack', () => {
    const list = chain();
    list[1].committedDate = '2027-01-20';   // B has plenty of room
    const plan = planCascade(list, 'A', '2027-01-12');
    expect(plan.promises).toEqual([]);
    expect(planCascade(chain(), 'A', '2027-01-08').promises).toEqual([]);   // an earlier date moves nothing
  });

  it('moves a promise at once for its waiting side or an admin, and proposes it otherwise', () => {
    expect(planCascade(chain(), 'A', '2027-01-12', { me: 'rec-B' }).promises.map((p) => p.mode)).toEqual(['apply', 'propose']);
    expect(planCascade(chain(), 'A', '2027-01-12', { me: 'someone', isAdmin: () => true }).promises.map((p) => p.mode))
      .toEqual(['apply', 'apply']);
    const proposed = planCascade(chain(), 'A', '2027-01-12', { me: 'own-B' }).promises[0];
    expect(proposed).toMatchObject({ mode: 'propose', answeredBy: ['rec-B'] });   // the owner cannot move it alone
  });

  it('skips a promise that already has a change waiting', () => {
    const list = chain();
    list[1].pendingChange = { proposedBy: 'own-B', newDate: '2027-01-13' };
    const [b] = planCascade(list, 'A', '2027-01-12', { isAdmin: () => true }).promises;
    expect(b).toMatchObject({ id: 'B', mode: 'skip', note: 'already has a change waiting for an answer' });
  });

  it('suggests moving Jira due dates that fall before the new plan, and tells everyone once', () => {
    const plan = planCascade(chain(), 'A', '2027-01-12', { me: 'rec-A',
      dueDates: { 'X-1': '2027-01-10', 'X-2': '2027-01-20', 'X-3': '2027-01-13' } });
    expect(plan.tasks).toEqual([
      { key: 'X-1', oldDue: '2027-01-10', newDue: '2027-01-12', forCommitmentId: 'A' },
      { key: 'X-3', oldDue: '2027-01-13', newDue: '2027-01-15', forCommitmentId: 'C' },
    ]);
    expect(plan.notify.sort()).toEqual(['own-A', 'own-B', 'own-C', 'rec-B', 'rec-C']);   // not the person confirming
    expect(plan.counts).toEqual({ apply: 0, propose: 2, skip: 0, tasks: 2 });
  });

  it('ignores proposals, delivered promises and promises the person cannot see', () => {
    const list = chain();
    list[1].confirmation = 'proposed';
    expect(planCascade(list, 'A', '2027-01-12').promises).toEqual([]);
    const hidden = chain();
    hidden[1] = { id: 'B', restricted: true };
    expect(planCascade(hidden, 'A', '2027-01-12').promises).toEqual([]);
    expect(planCascade(chain(), 'nope', '2027-01-12')).toBeNull();
  });
});
