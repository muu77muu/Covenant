import { putCommitment } from '../adapters/store.js';
import { hasAuthority } from '../adapters/permissions.js';
import { reevaluate } from '../triggers/evaluate.js';
import { requestChangeDecision, notifyChangeDecided } from '../triggers/notify.js';
import { validateChange, mayPropose, mayDecide, proposeChange, decideChange, authorityOf } from '../engine/changes.js';
import { CONFIDENCE } from '../engine/risk.js';
import { logEvent } from '../engine/history.js';

// Actions on one commitment shared by the issue panel, the board and the Rovo agent:
// renegotiating it (propose a change, then the other side accepts or rejects it) and the owner's
// confidence. The caller has already loaded the commitment and checked that the user may see it;
// these functions check that the user may DO the action (Jira decides who is a project admin).
// Each returns { ok, message } or { error }.

export async function proposeChangeCore(c, input = {}, accountId) {
  const admin = await hasAuthority(c, accountId);   // project admin, or a lead of either team
  if (!mayPropose(c, accountId, admin)) {
    return { error: 'Only the owner, the person who recorded the promise, or a project administrator can propose a change.' };
  }
  const problems = validateChange(c, input);
  if (problems.length) return { error: problems.join(' ') };
  proposeChange(c, input, accountId);
  await putCommitment(c);
  const asked = await requestChangeDecision(c, c.pendingChange);   // @mentions the other side on the issue
  await reevaluate(c.id, undefined, { cascade: false });           // urgency counts the open question
  const canAccept = mayDecide(c, accountId, admin);
  return { ok: true, changeId: c.pendingChange.id, asked, canAccept,
    message: 'Change proposed. The promise keeps its current date until the other side accepts it.'
      + (asked ? ' They were @mentioned on the issue.' : '')
      + (canAccept ? ' As a project admin or team lead you can also accept it yourself.' : '') };
}

// opts.notify false: the caller tells everyone itself (a change set posts one summary comment).
// opts.reevaluate false: the caller re-scores afterwards (a change set does it once for all).
export async function decideChangeCore(c, { accept, note } = {}, accountId, { notify = true, reevaluate: rescore = true } = {}) {
  if (!c.pendingChange) return { error: 'There is no change waiting for an answer on this promise.' };
  const admin = await hasAuthority(c, accountId);
  if (!mayDecide(c, accountId, admin)) {
    return { error: 'The other side of the promise, or a project administrator, decides on this change. You proposed it.' };
  }
  const change = c.pendingChange;
  decideChange(c, { accept: Boolean(accept), note }, accountId, authorityOf(c, accountId));
  await putCommitment(c);
  if (notify && change.proposedBy !== accountId) await notifyChangeDecided(c, change, Boolean(accept), accountId);
  // A new date changes the risk of this promise and of the promises that wait on it.
  if (rescore) await reevaluate(c.id, undefined, { cascade: Boolean(accept) });
  return { ok: true, accepted: Boolean(accept),
    message: accept ? `Change accepted. The promise is now due on ${c.committedDate}.` : 'Change rejected. The promise keeps its date and wording.' };
}

// The owner's confidence that the promise makes its date. Low makes it at risk straight away,
// before any date has slipped; it counts for a week, then the owner is asked again.
export async function setConfidenceCore(c, { level, note } = {}, accountId) {
  if (c.ownerId !== accountId) return { error: 'Only the owner of the promise can set its confidence.' };
  if (!CONFIDENCE.includes(level)) return { error: `Confidence must be one of ${CONFIDENCE.join(', ')}.` };
  const at = new Date().toISOString();
  const clean = (typeof note === 'string' && note.trim().slice(0, 300)) || null;
  Object.assign(c, { confidence: level, confidenceNote: clean, confidenceUpdatedAt: at });
  logEvent(c, 'confidence', { by: accountId, level, note: clean }, at);
  await putCommitment(c);
  await reevaluate(c.id);
  return { ok: true, message: `Confidence set to ${level}.` };
}
