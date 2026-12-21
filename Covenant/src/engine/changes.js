import { logEvent } from './history.js';

// Renegotiation: changing a promise's date or wording takes BOTH sides.
// One side proposes a change (with a reason); the other side accepts or rejects it. Until then the
// promise keeps its current date, so a slip is never hidden by quietly editing the date.
// Pure functions (no Forge calls); the resolvers in src/actions/changes.js check who is asking.
//
// Who is who for one commitment:
//   owner     - c.ownerId: accountable for delivering (the providing side)
//   requester - c.capturedBy: the person who recorded the promise, usually on the waiting side
//   admin     - a project administrator, acting as delegate for either side

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_REASON = 300;
export const MAX_STATEMENT = 300;

// Checks a proposed change; returns a list of problems (empty when it is valid).
//   input: { newDate?, newStatement?, reason }
export function validateChange(c, input = {}) {
  const problems = [];
  const newDate = input.newDate || null;
  const newStatement = typeof input.newStatement === 'string' ? input.newStatement.trim() : '';
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (!c) return ['Commitment not found.'];
  if (c.lifecycle === 'fulfilled') problems.push('This promise is already delivered.');
  if (c.pendingChange) problems.push('A change is already waiting for an answer. Accept or reject it first.');
  if (newDate && !ISO_DATE.test(newDate)) problems.push('The new date must be YYYY-MM-DD.');
  if (newDate && newDate === c.committedDate) problems.push('The new date is the same as the current one.');
  if (newStatement.length > MAX_STATEMENT) problems.push(`The new wording can be at most ${MAX_STATEMENT} characters.`);
  if (newStatement && newStatement === c.statement) problems.push('The new wording is the same as the current one.');
  if (!newDate && !newStatement) problems.push('Give a new date, new wording, or both.');
  if (!reason) problems.push('Say why the promise has to change, so the other side can decide.');
  if (reason.length > MAX_REASON) problems.push(`The reason can be at most ${MAX_REASON} characters.`);
  return problems;
}

// Who may propose a change: either side of the promise, or a project admin.
export const mayPropose = (c, accountId, isAdmin) =>
  Boolean(accountId && (isAdmin || accountId === c.ownerId || accountId === c.capturedBy));

// Who may accept or reject a pending change: the OTHER side (owner or requester who did not
// propose it), or a project admin. A project admin may also accept their own proposal, as a
// delegate; the history records that, so it stays visible.
export function mayDecide(c, accountId, isAdmin) {
  const p = c?.pendingChange;
  if (!p || !accountId) return false;
  if (isAdmin) return true;
  const sides = [c.ownerId, c.capturedBy].filter(Boolean);
  return sides.includes(accountId) && accountId !== p.proposedBy;
}

// Records a proposal on the commitment (mutates and returns it).
export function proposeChange(c, input, accountId, at = new Date().toISOString()) {
  const change = {
    id: `chg-${Date.parse(at).toString(36)}`,
    oldDate: c.committedDate ?? null,
    newDate: input.newDate || null,
    oldStatement: input.newStatement ? c.statement : null,
    newStatement: (typeof input.newStatement === 'string' && input.newStatement.trim()) || null,
    reason: input.reason.trim(),
    proposedBy: accountId,
    proposedAt: at,
  };
  c.pendingChange = change;
  logEvent(c, 'change_proposed', { by: accountId, change }, at);
  return c;
}

// Accepts or rejects the pending change (mutates and returns it).
//   accept: true applies the new date / wording; the old date stays in the history.
//   authority: 'owner' | 'requester' | 'delegate' (project admin), recorded for the audit trail.
export function decideChange(c, { accept, note }, accountId, authority, at = new Date().toISOString()) {
  const change = c.pendingChange;
  if (!change) return c;
  delete c.pendingChange;
  const clean = (typeof note === 'string' && note.trim().slice(0, MAX_REASON)) || null;
  if (!accept) {
    logEvent(c, 'change_rejected', { by: accountId, authority, change, note: clean }, at);
    return c;
  }
  const fromDate = c.committedDate;
  if (change.newDate) c.committedDate = change.newDate;
  if (change.newStatement) c.statement = change.newStatement;
  // An approved recovery that needed a renegotiation is settled by an accepted change.
  delete c.renegotiationPending;
  // An owner forecast made for the old date says nothing about the new one.
  if (change.newDate && c.forecastSource === 'owner') { delete c.forecastDate; delete c.forecastSource; delete c.forecastUpdatedAt; }
  logEvent(c, 'change_accepted', { by: accountId, authority, change, fromDate, toDate: c.committedDate, note: clean }, at);
  return c;
}

// Which side someone acts for, for the history.
export function authorityOf(c, accountId) {
  if (accountId === c.ownerId) return 'owner';
  if (accountId === c.capturedBy) return 'requester';
  return 'delegate';
}
