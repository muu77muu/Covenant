import { describe, it, expect } from 'vitest';
import { urgencyScore, escalationsDue, escalationPolicy, levelFor } from '../urgency.js';

const TODAY = '2026-12-10';
const NOW = Date.parse('2026-12-10T12:00:00Z');
const base = { confirmation: 'confirmed', lifecycle: 'open', risk: 'on_track', riskReasons: [],
  impact: [], committedDate: '2026-12-30', criticality: 'normal' };
const policy = escalationPolicy({});

describe('urgency score', () => {
  it('is low for an on-track commitment far from its date', () => {
    const u = urgencyScore(base, TODAY);
    expect(u.score).toBe(0);
    expect(u.level).toBe('low');
  });

  it('rises with risk, time pressure, slip and downstream impact, and explains each', () => {
    const c = { ...base, risk: 'at_risk', committedDate: '2026-12-12', riskReasons: ['forecast_slip:2'],
      impact: [{ issueKey: 'M-1', days: 2 }, { issueKey: 'L-1', days: 1 }] };
    const u = urgencyScore(c, TODAY);
    // 40 (at risk) + 20 (due in 2 days) + 6 (slip 2×3) + 13 (2 issues ×5 + 3 days) = 79
    expect(u.score).toBe(79);
    expect(u.level).toBe('critical');
    expect(u.factors).toEqual(expect.arrayContaining(['at risk', 'due in 2 day(s)', 'forecast 2 day(s) late']));
  });

  it('weights by criticality and caps at 100', () => {
    const c = { ...base, risk: 'at_risk', lifecycle: 'breached', committedDate: '2026-12-01' };
    expect(urgencyScore({ ...c, criticality: 'low' }, TODAY).score).toBe(42);     // 70 × 0.6
    expect(urgencyScore({ ...c, criticality: 'critical' }, TODAY).score).toBe(100); // 70 × 1.6, capped
  });

  it('is not scored for unconfirmed or delivered commitments', () => {
    expect(urgencyScore({ ...base, confirmation: 'proposed', risk: 'at_risk' }, TODAY).level).toBe('none');
    expect(urgencyScore({ ...base, lifecycle: 'fulfilled' }, TODAY).score).toBe(0);
  });

  it('maps scores to levels', () => {
    expect([0, 20, 45, 70].map(levelFor)).toEqual(['low', 'medium', 'high', 'critical']);
  });
});

describe('escalations', () => {
  it('reminds the owner within the reminder window, once per committed date', () => {
    const c = { ...base, committedDate: '2026-12-14' };
    expect(escalationsDue(c, TODAY, NOW, policy)).toEqual([
      { key: 'reminder:2026-12-14', kind: 'owner_reminder', to: 'owner' }]);
    expect(escalationsDue({ ...c, escalations: { 'reminder:2026-12-14': 'x' } }, TODAY, NOW, policy)).toEqual([]);
    expect(escalationsDue({ ...base, committedDate: '2026-12-20' }, TODAY, NOW, policy)).toEqual([]);
  });

  it('escalates a commitment still at risk after the threshold, once per at-risk period', () => {
    const c = { ...base, risk: 'at_risk', atRiskSince: '2026-12-09T11:00:00Z' };   // 25 hours ago
    expect(escalationsDue(c, TODAY, NOW, policy).map((e) => e.kind)).toEqual(['still_at_risk']);
    expect(escalationsDue({ ...c, atRiskSince: '2026-12-10T00:00:00Z' }, TODAY, NOW, policy)).toEqual([]);
    expect(escalationsDue(c, TODAY, NOW, escalationPolicy({ ESCALATION_AT_RISK_HOURS: '48' }))).toEqual([]);
  });

  it('escalates breaches only for high and critical commitments', () => {
    const c = { ...base, risk: 'at_risk', lifecycle: 'breached', committedDate: '2026-12-08' };
    expect(escalationsDue({ ...c, criticality: 'high' }, TODAY, NOW, policy).map((e) => e.kind)).toEqual(['critical_breach']);
    expect(escalationsDue(c, TODAY, NOW, policy)).toEqual([]);
  });

  it('never escalates unconfirmed or fulfilled commitments', () => {
    expect(escalationsDue({ ...base, confirmation: 'proposed', committedDate: '2026-12-11' }, TODAY, NOW, policy)).toEqual([]);
    expect(escalationsDue({ ...base, lifecycle: 'fulfilled', committedDate: '2026-12-11' }, TODAY, NOW, policy)).toEqual([]);
  });
});
