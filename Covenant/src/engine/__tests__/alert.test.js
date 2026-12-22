import { describe, it, expect } from 'vitest';
import { alertFrom } from '../teams.js';

// The one rule behind the red circle (critical) and the yellow triangle (at risk), shared by the
// map arrows, the box badges, the board's status column and the issue panel.
describe('critical versus at risk', () => {
  it('is critical when breached, or at risk with critical urgency', () => {
    expect(alertFrom('breached', 'low')).toBe('critical');
    expect(alertFrom('at_risk', 'critical')).toBe('critical');
  });
  it('is at risk when at risk below critical urgency', () => {
    for (const level of ['high', 'medium', 'low', 'none', undefined]) expect(alertFrom('at_risk', level)).toBe('at_risk');
  });
  it('never warns about a healthy, delivered or unconfirmed promise, whatever its score', () => {
    for (const status of ['on_track', 'delivered', 'proposed']) expect(alertFrom(status, 'critical')).toBeNull();
  });
});
