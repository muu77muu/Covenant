import { daysBetween } from './dates.js';
import { downstream } from './dependencies.js';

const FRESH_DAYS = 7; // approximates the spec's "5 working days"

export function pickForecast(c, issue, today) {
  if (issue.resolvedOn) return { date: issue.resolvedOn, source: 'actual' };
  if (c.forecastSource === 'owner' && c.forecastDate &&
      daysBetween(c.forecastUpdatedAt, today) <= FRESH_DAYS) {
    return { date: c.forecastDate, source: 'owner' };
  }
  if (issue.dueDate) return { date: issue.dueDate, source: 'jira_due_date' }; // planning proxy
  return null;
}

export function evaluateCommitment(c, graph, issue, today) {
  if (c.confirmation !== 'confirmed') return { risk: 'unknown', reasons: ['not_confirmed'], impact: [] };
  const f = pickForecast(c, issue, today);
  if (issue.resolvedOn) {
    const late = daysBetween(c.committedDate, issue.resolvedOn) > 0;
    return { risk: late ? 'at_risk' : 'on_track', lifecycle: late ? 'breached' : 'fulfilled',
             reasons: [late ? 'delivered_late' : 'delivered'], impact: [] };
  }
  if (daysBetween(c.committedDate, today) > 0) {
    return { risk: 'at_risk', lifecycle: 'breached', reasons: ['deadline_passed'], forecast: f, impact: [] };
  }
  if (!f) return { risk: 'unknown', reasons: ['no_current_forecast'], impact: [] };

  const reasons = [];
  const slip = daysBetween(c.committedDate, f.date);
  if (slip > 0) reasons.push(`forecast_slip:${slip}`);
  const impact = downstream(c.deliverableIssueKey, f.date, graph);
  if (impact.some((i) => (i.days ?? 0) > 0)) reasons.push('downstream_conflict');
  return { risk: reasons.length ? 'at_risk' : 'on_track', lifecycle: 'open', reasons, forecast: f, slip, impact };
}