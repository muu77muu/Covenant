import { describe, it, expect } from 'vitest';
import { outcomeOf, trackRecord, dateMoves } from '../reliability.js';

const promise = (over = {}) => ({ id: 'c1', deliverableIssueKey: 'A-1', confirmation: 'confirmed', committedDate: '2026-03-10',
  providerTeam: 'Backend', recipientTeam: 'Frontend', history: [], ...over });
const moved = { history: [{ type: 'change_accepted', fromDate: '2026-03-05', toDate: '2026-03-10' }] };

describe('track record', () => {
  it('counts the date first promised and every accepted move later', () => {
    expect(dateMoves(promise(moved))).toEqual({ firstDate: '2026-03-05', moves: 1, daysMoved: 5 });
  });
  it('tells on time, kept after an agreed change, late and missed apart', () => {
    expect(outcomeOf(promise(), 'delivered', '2026-03-09').result).toBe('on_time');
    expect(outcomeOf(promise(moved), 'delivered', '2026-03-08').result).toBe('after_change');
    expect(outcomeOf(promise(), 'delivered', '2026-03-13')).toMatchObject({ result: 'late', lateBy: 3 });
    expect(outcomeOf(promise(), 'breached', '2026-03-12')).toMatchObject({ result: 'missed', lateBy: 2 });
  });
  it('ignores open, on-track and unconfirmed promises', () => {
    expect(outcomeOf(promise(), 'on_track', '2026-03-01')).toBeNull();
    expect(outcomeOf(promise({ confirmation: 'proposed' }), 'delivered', '2026-03-01')).toBeNull();
  });
  it('scores each team and lists the least reliable first', () => {
    const o = (provider, result, closedOn = '2026-03-01') => ({ provider, result, closedOn, moves: 0, daysMoved: 0, lateBy: result === 'late' ? 2 : 0 });
    const r = trackRecord([o('Backend', 'on_time'), o('Backend', 'late'), o('Design', 'on_time'), o('Design', 'after_change', '2026-04-02')]);
    expect(r.teams.map((t) => [t.team, t.keptRate])).toEqual([['Backend', 50], ['Design', 100]]);
    expect(r.teams[0]).toMatchObject({ closed: 2, late: 1, avgLateBy: 2 });
    expect(r.total).toMatchObject({ closed: 4, keptRate: 75, firstDateRate: 50 });
    expect(r.months.map((m) => m.team)).toEqual(['2026-03', '2026-04']);
  });
});
