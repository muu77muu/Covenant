import { daysBetween } from './dates.js';
import { downstream } from './dependencies.js';
import { graphSignals, describeGraphSignal } from './graphEvidence.js';

const FRESH_DAYS = 7; // approximates the spec's "5 working days"
export const STALE_DAYS = 7; // no change on the deliverable for this long while open = "gone quiet"
export const CONFIDENCE = ['high', 'medium', 'low'];

// The owner's own confidence counts while it is fresh (set in the last FRESH_DAYS days).
export function currentConfidence(c, today) {
  if (!CONFIDENCE.includes(c.confidence) || !c.confidenceUpdatedAt) return null;
  return daysBetween(c.confidenceUpdatedAt, today) <= FRESH_DAYS ? c.confidence : null;
}

// Progress signals read from Jira and from the owner, beyond the dates alone.
//   risks:   make the promise at risk (low confidence, not enough time left for the estimate,
//            not started on the last day)
//   signals: worth a look but not at risk on their own (gone quiet, only fairly confident).
//            They add to urgency and can nudge the owner (see engine/urgency.js).
export function progressSignals(c, issue, today) {
  const risks = [];
  const signals = [];
  const daysLeft = c.committedDate ? daysBetween(today, c.committedDate) : null;
  const confidence = currentConfidence(c, today);
  if (confidence === 'low') risks.push('low_confidence');
  if (confidence === 'medium') signals.push('medium_confidence');
  if (daysLeft !== null && daysLeft >= 0) {
    // The remaining estimate is longer than the days left: it cannot finish in time even if work
    // continues without a break.
    if (issue.remainingDays != null && issue.remainingDays > Math.max(daysLeft, 0)) {
      risks.push(`not_enough_time:${issue.remainingDays}:${daysLeft}`);
    } else if (issue.remainingDays == null && issue.statusCategory === 'new' && daysLeft <= 1) {
      risks.push(`not_started:${daysLeft}`);
    }
  }
  if (issue.updatedOn) {
    const quiet = daysBetween(issue.updatedOn, today);
    if (quiet >= STALE_DAYS) signals.push(`stale:${quiet}`);
  }
  // Teamwork Graph evidence saved from the last time a person looked (engine/graphEvidence.js):
  // no linked code close to the date, or the graph names a different owning team. Signals only.
  signals.push(...graphSignals(c, today, c.providerTeam ?? c.jiraProviderTeam?.name ?? null));
  return { risks, signals };
}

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
  const { risks, signals } = progressSignals(c, issue, today);
  if (!f) {
    return risks.length ? { risk: 'at_risk', lifecycle: 'open', reasons: risks, signals, impact: [] }
      : { risk: 'unknown', reasons: ['no_current_forecast'], signals, impact: [] };
  }

  const reasons = [...risks];
  const slip = daysBetween(c.committedDate, f.date);
  if (slip > 0) reasons.push(`forecast_slip:${slip}`);
  const impact = downstream(c.deliverableIssueKey, f.date, graph);
  if (impact.some((i) => (i.days ?? 0) > 0)) reasons.push('downstream_conflict');
  return { risk: reasons.length ? 'at_risk' : 'on_track', lifecycle: 'open', reasons, signals, forecast: f, slip, impact };
}
// Plain-language wording for the reason codes above, for people reading the panel, the project
// page and the Jira comments. The codes themselves stay stable for the agent and for tests.
export function describeReason(code) {
  const [kind, n] = String(code).split(':');
  switch (kind) {
    case 'forecast_slip': return `forecast is ${n} day(s) after the committed date`;
    case 'downstream_conflict': return 'work that depends on it becomes late';
    case 'deadline_passed': return 'the committed date has passed without delivery';
    case 'delivered_late': return 'delivered after the committed date';
    case 'delivered': return 'delivered on time';
    case 'no_current_forecast': return 'no due date or owner forecast to check against';
    case 'not_confirmed': return 'waiting for the owner or a project admin to confirm';
    case 'low_confidence': return 'the owner is not confident it will make the date';
    case 'medium_confidence': return 'the owner is only fairly confident';
    case 'not_enough_time': {
      const [, remaining, left] = String(code).split(':');
      return `${remaining} day(s) of work estimated, ${left} day(s) left`;
    }
    case 'not_started': return n === '0' ? 'due today and not started' : 'due tomorrow and not started';
    case 'stale': return `no update on the issue for ${n} days`;
    default: return describeGraphSignal(code) ?? String(code);
  }
}
export const describeReasons = (codes = []) => codes.map(describeReason);
