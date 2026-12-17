import { describe, it, expect } from 'vitest';
import { evaluateAction } from '../rules.js';
import { downstream } from '../dependencies.js';

const dec = (id, rules) => ({ id, revision: 1, status: 'active', confirmation: 'confirmed', rules });
const DEC001 = dec('DEC-001', [{ ruleId: 'r1', effect: 'REQUIRE', actionType: 'CUSTOMER_RELEASE',
  scope: { component: 'payments' }, condition: { field: 'securityReviewStatus', op: 'EQUALS', value: 'APPROVED' } }]);
const mocks = { actionType: 'USE_MOCK_ENDPOINTS', component: 'payments', audience: 'internal', approvals: [] };

describe('constraint checker', () => {
  it('rejects skipping security review', () => {
    const r = evaluateAction({ actionType: 'CUSTOMER_RELEASE', component: 'payments', timing: 'now',
      securityReviewStatus: 'NOT_STARTED' }, [DEC001]);
    expect(r.result).toBe('CONFLICT');
  });
  it('context A: mocks allowed internally', () => {
    const A = dec('DEC-002', [{ ruleId: 'a', effect: 'ALLOW_IF', actionType: 'USE_MOCK_ENDPOINTS',
      scope: { component: 'payments' }, condition: { field: 'audience', op: 'EQUALS', value: 'internal' } }]);
    expect(evaluateAction(mocks, [DEC001, A]).result).toBe('ALLOWED');
  });
  it('context B: mocks prohibited', () => {
    const B = dec('DEC-002', [{ ruleId: 'b', effect: 'PROHIBIT', actionType: 'USE_MOCK_ENDPOINTS',
      scope: { component: 'payments' } }]);
    expect(evaluateAction(mocks, [DEC001, B]).result).toBe('CONFLICT');
  });
  it('context C: mocks need security approval', () => {
    const C = dec('DEC-002', [{ ruleId: 'c', effect: 'ALLOW_IF', actionType: 'USE_MOCK_ENDPOINTS',
      scope: { component: 'payments' }, condition: { field: 'approvals', op: 'PRESENT', value: 'security' } }]);
    expect(evaluateAction(mocks, [DEC001, C]).result).toBe('CONDITIONAL');
  });
  it('missing field is UNKNOWN, never ALLOWED', () => {
    expect(evaluateAction({ actionType: 'CUSTOMER_RELEASE', component: 'payments', timing: 'now' }, [DEC001]).result)
      .toBe('UNKNOWN');
  });
  it('superseded decisions are ignored', () => {
    expect(evaluateAction({ actionType: 'CUSTOMER_RELEASE', component: 'payments', timing: 'now',
      securityReviewStatus: 'NOT_STARTED' }, [{ ...DEC001, status: 'superseded' }]).result).toBe('NOT_APPLICABLE');
  });
});

describe('dependencies', () => {
  it('remaining estimate turns a 1-day overlap into a 3-day delay', () => {
    const g = { 'PAY-104': { blocks: ['MOB-21'] }, 'MOB-21': { dueDate: '2026-12-18', remainingDays: 2, blocks: [] } };
    expect(downstream('PAY-104', '2026-12-19', g)[0]).toMatchObject({ kind: 'delay', days: 3 });
  });
  it('cycles terminate', () => {
    const g = { A: { blocks: ['B'] }, B: { dueDate: '2026-12-20', remainingDays: 1, blocks: ['A'] } };
    expect(downstream('A', '2026-12-19', g)).toHaveLength(1);
  });
});
describe('option parsing and simulation', () => {
  it('rejects an option without the fields its type needs', async () => {
    const { parseOption } = await import('../../actions/core.js');
    expect(() => parseOption('{"type":"RESCHEDULE"}')).toThrow(/newDate/);
  });
  it('decoupling a blocked task removes its downstream delay', async () => {
    const { simulate } = await import('../simulate.js');
    const g = { 'PAY-1': { blocks: ['MOB-1'] }, 'MOB-1': { dueDate: '2026-12-18', remainingDays: 2, blocks: [] } };
    const r = simulate({ type: 'DECOUPLE', fromKey: 'PAY-1', toKey: 'MOB-1' }, { deliverableIssueKey: 'PAY-1' },
      g, '2026-12-19', '2026-12-10');
    expect(r.improved).toBe(true);
    expect(g['PAY-1'].blocks).toEqual(['MOB-1']);   // the real graph is not mutated
  });
  it('decisions without rules are tolerated', () => {
    expect(evaluateAction({ actionType: 'X' }, [dec('D', undefined)]).result).toBe('NOT_APPLICABLE');
  });
});

import { describeReason } from '../risk.js';
describe('reason wording', () => {
  it('turns reason codes into plain language', () => {
    expect(describeReason('forecast_slip:2')).toBe('forecast is 2 day(s) after the committed date');
    expect(describeReason('downstream_conflict')).toBe('work that depends on it becomes late');
    expect(describeReason('something_new')).toBe('something_new');
  });
});
