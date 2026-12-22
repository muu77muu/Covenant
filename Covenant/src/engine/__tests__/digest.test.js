import { describe, it, expect } from 'vitest';
import { buildDigests, digestText } from '../digest.js';

const today = '2027-01-01';
const p = (over) => ({ id: over.id, deliverableIssueKey: over.id, confirmation: 'confirmed', lifecycle: 'open', risk: 'on_track',
  committedDate: '2027-01-08', providerTeam: 'Backend', recipientTeam: 'Frontend', ownerId: 'ana', capturedBy: 'ben', ...over });

describe('weekly digest', () => {
  it('gives each person what they owe, what is owed to them and what waits for them', () => {
    const list = [p({ id: 'A-1', risk: 'at_risk' }), p({ id: 'A-2', committedDate: '2027-03-01' }),
      p({ id: 'A-3', confirmation: 'proposed' }), p({ id: 'A-4', pendingChange: { proposedBy: 'ana', newDate: '2027-01-20' } })];
    const d = Object.fromEntries(buildDigests(list, today).map((x) => [x.accountId, x]));
    expect(d.ana.counts).toEqual({ answer: 1, owes: 2, owed: 0, troubled: 1 });   // A-2 is far off; A-3 to confirm
    expect(d.ana.issueKey).toBe('A-3');
    expect(d.ben.counts).toMatchObject({ answer: 1, owed: 2 });                     // decides A-4's change
    expect(digestText(d.ana).subject).toBe('Covenant weekly: 1 waiting for your answer, 1 at risk or breached, 2 you owe, 0 owed to you');
    expect(digestText(d.ana).body).toContain('A-1: Backend → Frontend, due 2027-01-08 (AT RISK)');
  });
  it('sends nothing when nothing is due, slipping or waiting', () => {
    expect(buildDigests([p({ id: 'A-9', committedDate: '2027-06-01' }), p({ id: 'A-8', lifecycle: 'fulfilled' })], today)).toEqual([]);
  });
});
