import { describe, it, expect } from 'vitest';
import { planCommitment } from '../planning.js';

const TODAY = '2026-12-10';
// AUTH-1 (2 days left, due 12-13) blocks PAY-1 (3 days left, due 12-17) blocks MOB-1 (2 days, due 12-18)
const graph = {
  'AUTH-1': { dueDate: '2026-12-13', remainingDays: 2, blocks: ['PAY-1'] },
  'PAY-1': { dueDate: '2026-12-17', remainingDays: 3, blocks: ['MOB-1'] },
  'MOB-1': { dueDate: '2026-12-18', remainingDays: 2, blocks: [] },
  'WEB-1': { dueDate: '2026-12-14', remainingDays: 2, blocks: [] },
};

describe('commitment planning', () => {
  it('finds the latest safe date from the tightest downstream task', () => {
    const p = planCommitment({ deliverableKey: 'AUTH-1', graph, today: TODAY });
    // PAY-1 needs 3 days before 12-17 -> 12-14; MOB-1 needs 3+2 days before 12-18 -> 12-13
    expect(p.latestSafe).toBe('2026-12-13');
    expect(p.binding.issueKey).toBe('MOB-1');
    expect(p.earliest).toBe('2026-12-12');
    expect(p.suggested).toBe('2026-12-13');   // planned due date, and it is safe
    expect(p.warnings).toEqual([]);
  });

  it('includes waiting issues the person adds, and warns when the chosen date makes them late', () => {
    const p = planCommitment({ deliverableKey: 'AUTH-1', waitingKeys: ['WEB-1'], graph, today: TODAY, committedDate: '2026-12-14' });
    expect(p.latestSafe).toBe('2026-12-12');           // WEB-1: due 12-14 minus 2 days
    expect(p.binding.issueKey).toBe('WEB-1');
    expect(p.suggested).toBe('2026-12-12');
    expect(p.rows.find((r) => r.issueKey === 'WEB-1').lateDays).toBe(2);
    expect(p.warnings.join(' ')).toMatch(/WEB-1 2 day\(s\) late/);
  });

  it('flags a deliverable that cannot finish before the latest safe date', () => {
    const g = { ...graph, 'AUTH-1': { ...graph['AUTH-1'], remainingDays: 5 } };
    const p = planCommitment({ deliverableKey: 'AUTH-1', graph: g, today: TODAY });
    expect(p.warnings[0]).toMatch(/Even starting now/);
  });

  it('returns null for an unknown deliverable', () => {
    expect(planCommitment({ deliverableKey: 'X-1', graph, today: TODAY })).toBeNull();
  });
});
