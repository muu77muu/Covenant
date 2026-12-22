import { listProjects, commitmentsForProject, deleteCommitment, putCommitment } from '../adapters/store.js';
import { isProjectAdmin } from '../adapters/permissions.js';
import { reevaluate } from '../triggers/evaluate.js';
import { logEvent } from '../engine/history.js';

// Taking a promise away: archive (the default, undoable) or delete (for good, only once archived).
// Only a project administrator of the promise's project may do either: owners and other members
// change a promise through "Change" (the other side agrees), so a promise cannot quietly disappear
// from the people waiting on it.
//
// Archive: the promise is hidden from the map, the tables, the issue panel and Teamwork Graph, and is
//   no longer scored or escalated. Its record and history are kept, with who archived it, when and
//   why, and it can be restored. Its track-record entry, if it closed, still counts.
// Delete: removes the record, its issue index rows, its recovery proposals and its graph copy.
// Either way, promises that waited on it are re-scored quietly, so their urgency and "depends on"
// reasons stop (or start again, on restore) pointing at it.

const MAX_DEPENDENTS = 50;   // re-scored in this request; the daily job catches any others
const REASON_MAX = 300;

async function mayRemove(c, accountId) {
  if (!accountId) return 'Sign in first.';
  if (!(await isProjectAdmin(c.projectKey))) {
    return `Only an administrator of project ${c.projectKey} can archive or delete promises. Ask them, or propose a change instead.`;
  }
  return null;
}

// Promises (active ones) that list this one as something they wait on, in any project.
async function rescoreDependents(id) {
  const dependents = [];
  for (const key of await listProjects()) {
    for (const d of await commitmentsForProject(key)) {
      if ((d.upstream ?? []).some((u) => u.id === id)) dependents.push(d.id);
    }
    if (dependents.length >= MAX_DEPENDENTS) break;
  }
  for (const d of dependents.slice(0, MAX_DEPENDENTS)) await reevaluate(d, undefined, { cascade: false, quiet: true });
  return dependents.length;
}
const rescored = (n) => (n ? `; ${n} promise(s) that waited on it were re-scored` : '');

export async function archiveCommitmentCore(c, accountId, reason) {
  const denied = await mayRemove(c, accountId);
  if (denied) return { error: denied };
  if (c.archived) return { error: 'This promise is already archived.' };
  const note = (typeof reason === 'string' ? reason.trim() : '').slice(0, REASON_MAX) || null;
  c.archived = { by: accountId, at: new Date().toISOString(), reason: note };
  logEvent(c, 'archived', { by: accountId, reason: note });
  await putCommitment(c);                       // also takes it out of Teamwork Graph
  const n = await rescoreDependents(c.id);
  return { ok: true, message: `Archived the promise on ${c.deliverableIssueKey}${rescored(n)}. A project admin can restore it from More → Archived promises.` };
}

export async function restoreCommitmentCore(c, accountId) {
  const denied = await mayRemove(c, accountId);
  if (denied) return { error: denied };
  if (!c.archived) return { error: 'This promise is not archived.' };
  delete c.archived;
  logEvent(c, 'restored', { by: accountId });
  await putCommitment(c);                       // back in Teamwork Graph
  await reevaluate(c.id, undefined, { cascade: false, quiet: true });   // its risk may have moved meanwhile
  const n = await rescoreDependents(c.id);
  return { ok: true, message: `Restored the promise on ${c.deliverableIssueKey}${rescored(n)}.` };
}

export async function deleteCommitmentCore(c, accountId) {
  const denied = await mayRemove(c, accountId);
  if (denied) return { error: denied };
  if (!c.archived) return { error: 'Archive the promise first; only archived promises can be deleted for good.' };
  await deleteCommitment(c);
  const n = await rescoreDependents(c.id);
  return { ok: true, message: `Deleted the promise on ${c.deliverableIssueKey} for good${rescored(n)}.` };
}
