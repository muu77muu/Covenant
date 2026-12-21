import { daysBetween } from './dates.js';
import { slipCount } from './history.js';

// Urgency answers "which commitment needs attention first?" with one explainable number.
// It is pure (no Forge calls) so it can run anywhere and be unit-tested.
//
// Score = (risk + breach + time pressure + slip + downstream impact) × criticality, capped at 100.
// Every part that adds points also adds a plain-language factor, so the panel and the agent can
// say WHY something is urgent, not just how urgent it is.

export const CRITICALITY = ['low', 'normal', 'high', 'critical'];
const WEIGHT = { low: 0.6, normal: 1, high: 1.3, critical: 1.6 };

const LEVELS = [[70, 'critical'], [45, 'high'], [20, 'medium'], [0, 'low']];
export const levelFor = (score) => LEVELS.find(([min]) => score >= min)[1];

// Escalation policy. Thresholds can be overridden with Forge environment variables
// (for example ESCALATION_AT_RISK_HOURS=0 to demo the PM escalation without waiting a day).
export function escalationPolicy(env = process.env) {
  const num = (v, d) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);
  return {
    reminderDays: num(env.ESCALATION_REMINDER_DAYS, 5),   // remind the owner this many days before the date
    atRiskHours: num(env.ESCALATION_AT_RISK_HOURS, 24),   // escalate if still at risk after this long
    breachCriticality: ['high', 'critical'],              // which breached commitments escalate
  };
}

const slipDays = (c) => {
  const r = (c.riskReasons ?? []).find((x) => x.startsWith('forecast_slip:'));
  return r ? Number(r.split(':')[1]) || 0 : 0;
};

// c: a commitment after evaluation (risk, riskReasons, impact, lifecycle, committedDate, criticality)
export function urgencyScore(c, today) {
  const done = c.lifecycle === 'fulfilled' || c.confirmation !== 'confirmed';
  if (done) {
    return { score: 0, level: 'none',
      factors: [c.confirmation !== 'confirmed' ? 'waiting for the owner or a project admin to confirm' : 'delivered'] };
  }
  const factors = [];
  let points = 0;
  const add = (n, why) => { if (n > 0) { points += n; factors.push(why); } };

  if (c.risk === 'at_risk') add(40, 'at risk');
  else if (c.risk === 'unknown') add(15, 'risk unknown (no current forecast)');

  if (c.lifecycle === 'breached') add(30, 'committed date has passed');

  const daysLeft = c.committedDate ? daysBetween(today, c.committedDate) : null;
  if (daysLeft !== null && c.lifecycle !== 'breached') {
    if (daysLeft <= 0) add(25, 'due today');
    else if (daysLeft <= 2) add(20, `due in ${daysLeft} day(s)`);
    else if (daysLeft <= 5) add(12, `due in ${daysLeft} days`);
    else if (daysLeft <= 10) add(5, `due in ${daysLeft} days`);
  }

  const slip = slipDays(c);
  add(Math.min(slip * 3, 15), `forecast ${slip} day(s) late`);

  const late = (c.impact ?? []).filter((i) => (i.days ?? 0) > 0);
  const lateDays = late.reduce((s, i) => s + i.days, 0);
  add(Math.min(late.length * 5 + lateDays, 15), `${late.length} downstream issue(s) late by ${lateDays} day(s) in total`);

  // c.upstream: commitments this one depends on (set by reevaluate from Blocks links).
  const troubledUpstream = (c.upstream ?? []).filter((u) => u.status === 'at_risk' || u.status === 'breached');
  if (troubledUpstream.length) {
    const who = [...new Set(troubledUpstream.map((u) => u.team))].join(', ');
    add(10, `depends on an at-risk commitment from ${who}`);
  }

  // Softer progress signals (engine/risk.js progressSignals): not at risk on their own, but worth a look.
  const signals = c.signals ?? [];
  const stale = signals.find((x) => x.startsWith('stale:'));
  if (stale) add(8, `no update on the issue for ${stale.split(':')[1]} days`);
  if (signals.includes('medium_confidence')) add(5, 'owner is only fairly confident');
  // Teamwork Graph evidence (engine/graphEvidence.js)
  const noCode = signals.find((x) => x.startsWith('no_code_activity:'));
  if (noCode) add(8, 'no linked branch, commit or build in Teamwork Graph, and the date is close');
  if (signals.some((x) => x.startsWith('team_mismatch:'))) add(3, 'Teamwork Graph names a different owning team');
  if (c.pendingChange) add(5, 'a change to the promise is waiting for an answer');
  const slips = slipCount(c);
  if (slips >= 2) add(5, `date already moved ${slips} times`);

  const criticality = CRITICALITY.includes(c.criticality) ? c.criticality : 'normal';
  if (criticality !== 'normal') factors.push(`${criticality} criticality`);
  const score = Math.min(100, Math.round(points * WEIGHT[criticality]));
  return { score, level: levelFor(score), daysLeft, factors };
}

// Which escalations are due now and have not been sent yet. Each has a stable key, so it fires
// once per episode: once per committed date for reminders and breaches, and once per at-risk
// period for the PM escalation (a new at-risk period can escalate again).
//   c.atRiskSince: ISO time the commitment last became at risk (set by reevaluate)
//   c.escalations: { [key]: ISO time sent }
export function escalationsDue(c, today, nowMs, policy = escalationPolicy()) {
  if (c.confirmation !== 'confirmed' || c.lifecycle === 'fulfilled') return [];
  const sent = c.escalations ?? {};
  const due = [];
  const push = (e) => { if (!sent[e.key]) due.push(e); };
  const daysLeft = c.committedDate ? daysBetween(today, c.committedDate) : null;

  if (daysLeft !== null && daysLeft >= 0 && daysLeft <= policy.reminderDays && c.lifecycle !== 'breached') {
    push({ key: `reminder:${c.committedDate}`, kind: 'owner_reminder', to: 'owner' });
  }
  if (c.risk === 'at_risk' && c.atRiskSince && c.lifecycle !== 'breached'
      && nowMs - Date.parse(c.atRiskSince) >= policy.atRiskHours * 3600 * 1000) {
    push({ key: `at_risk:${c.atRiskSince}`, kind: 'still_at_risk', to: 'escalation' });
  }
  // Gone quiet: nobody touched the deliverable for a week while the promise is open. Nudges the
  // owner once per quiet period (the key is the issue's last update day).
  if ((c.signals ?? []).some((x) => x.startsWith('stale:')) && c.lifecycle !== 'breached' && c.issueUpdatedOn) {
    push({ key: `stale:${c.issueUpdatedOn}`, kind: 'stale_nudge', to: 'owner' });
  }
  if (c.lifecycle === 'breached' && policy.breachCriticality.includes(c.criticality)) {
    push({ key: `breach:${c.committedDate}`, kind: 'critical_breach', to: 'escalation' });
  }
  return due;
}
