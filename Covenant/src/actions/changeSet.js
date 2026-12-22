import api, { route } from '@forge/api';
import { listProjects, commitmentsForProject, getCommitment, putCommitment } from '../adapters/store.js';
import { redact, isProjectAdmin, hasAuthority } from '../adapters/permissions.js';
import { searchIssues } from '../adapters/jiraSearch.js';
import { reevaluate } from '../triggers/evaluate.js';
import { postChangeSetSummary } from '../triggers/notify.js';
import { decideChangeCore } from './changes.js';
import { planCascade } from '../engine/cascade.js';
import { mayDecide, proposeChange, authorityOf } from '../engine/changes.js';
import { logEvent } from '../engine/history.js';

// Change sets: accepting a new date together with its knock-on changes (engine/cascade.js).
//
//   previewChangeSetCore  plans it: which promises wait on this one and must move, which Jira due
//                         dates should follow, which releases would ship late, and who is told
//   applyChangeSetCore    carries out what the person ticked, in one go:
//                           1. accepts the root change
//                           2. moves each knock-on promise (or proposes the move to its other side)
//                           3. moves the Jira due dates (as the user, so Jira checks they may)
//                           4. posts ONE summary comment that @mentions everyone involved once
//                           5. re-scores everything quietly, so nobody gets a second comment per promise
//
// The plan is always recomputed on the server: the browser only says which rows to include.
// Shared by the board's Review changes tab, the issue panel and the agent's respond-to-change.

const MAX_COMMITMENTS = 500;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;

// Every commitment the person may see, in every project: chains cross projects.
async function visibleCommitments() {
  const all = [];
  for (const key of await listProjects()) {
    all.push(...(await commitmentsForProject(key)));
    if (all.length >= MAX_COMMITMENTS) break;
  }
  return (await redact(all.slice(0, MAX_COMMITMENTS))).filter((c) => !c.restricted);
}

// Jira due dates of the given issues, read as the user.
async function dueDatesOf(keys) {
  const valid = [...new Set(keys)].filter((k) => ISSUE_KEY.test(k)).slice(0, 50);
  if (!valid.length) return {};
  const found = await searchIssues(`key in (${valid.join(',')})`, 50).catch(() => []);
  return Object.fromEntries(found.map((i) => [i.key, i.dueDate]));
}

// The full plan for moving commitment `c` to `newDate`, as seen by `accountId`.
async function planFor(c, newDate, accountId) {
  const list = await visibleCommitments();
  if (!list.some((x) => x.id === c.id)) list.push(c);
  const admin = new Map();
  for (const key of new Set(list.map((x) => x.projectKey))) admin.set(key, await isProjectAdmin(key));
  const opts = { me: accountId, isAdmin: (k) => Boolean(admin.get(k)) };
  const first = planCascade(list, c.id, newDate, opts);
  if (!first) return null;
  const dueDates = await dueDatesOf([first.root.deliverableIssueKey, ...first.promises.map((p) => p.deliverableIssueKey)]);
  return planCascade(list, c.id, newDate, { ...opts, dueDates });
}

// newDate: the date to plan for. Leave out to plan the change waiting on the promise.
export async function previewChangeSetCore(c, { newDate } = {}, accountId) {
  const date = newDate || c.pendingChange?.newDate;
  if (!date) return { ok: true, plan: null, note: 'The change does not move the date, so nothing else moves.' };
  const plan = await planFor(c, date, accountId);
  if (!plan) return { error: 'This promise is delivered or has no committed date.' };
  const admin = await hasAuthority(c, accountId);
  return { ok: true, plan, canApply: Boolean(c.pendingChange) && mayDecide(c, accountId, admin) };
}

// Accepts the change waiting on `c` with the knock-on changes the person chose.
//   include: ids of knock-on promises to move (default: all that can be); tasks: issue keys whose
//   Jira due date should move (default: all suggested); note: optional note to the proposer.
export async function applyChangeSetCore(c, { include, tasks, note } = {}, accountId) {
  const change = c.pendingChange;
  if (!change) return { error: 'There is no change waiting for an answer on this promise.' };
  if (!mayDecide(c, accountId, await hasAuthority(c, accountId))) {
    return { error: 'The other side of the promise, or a project administrator, decides on this change.' };
  }
  // A change of wording only: nothing downstream moves, so it is a plain accept.
  if (!change.newDate) return decideChangeCore(c, { accept: true, note }, accountId);

  const plan = await planFor(c, change.newDate, accountId);
  if (!plan) return decideChangeCore(c, { accept: true, note }, accountId);
  const pick = (ids, x) => (Array.isArray(ids) ? ids.includes(x) : true);
  const chosen = plan.promises.filter((p) => p.mode !== 'skip' && pick(include, p.id));
  const left = plan.promises.filter((p) => p.mode !== 'skip' && !pick(include, p.id));
  const chosenTasks = plan.tasks.filter((t) => pick(tasks, t.key));
  const at = new Date().toISOString();
  const reason = `Follows from ${c.deliverableIssueKey} moving to ${change.newDate}: ${change.reason}`.slice(0, 300);

  // 1. the root change (no comment of its own, no re-scoring yet)
  const decided = await decideChangeCore(c, { accept: true, note }, accountId, { notify: false, reevaluate: false });
  if (decided.error) return decided;

  // 2. the knock-on promises, each re-read so nothing is lost to a stale copy
  const applied = [];
  const proposed = [];
  const skipped = plan.promises.filter((p) => p.mode === 'skip');
  for (const p of chosen) {
    const d = await getCommitment(p.id);
    if (!d || d.pendingChange || d.lifecycle === 'fulfilled') { skipped.push(p); continue; }
    if (p.mode === 'apply') {
      const moved = { id: `chg-${Date.parse(at).toString(36)}-${applied.length}`, oldDate: d.committedDate, newDate: p.newDate,
        oldStatement: null, newStatement: null, reason, proposedBy: accountId, proposedAt: at, cascadeFrom: c.id };
      const fromDate = d.committedDate;
      d.committedDate = p.newDate;
      if (d.forecastSource === 'owner') { delete d.forecastDate; delete d.forecastSource; delete d.forecastUpdatedAt; }
      logEvent(d, 'change_accepted', { by: accountId, authority: authorityOf(d, accountId), change: moved,
        fromDate, toDate: p.newDate, note: `knock-on of ${c.deliverableIssueKey}` }, at);
      applied.push(p);
    } else {
      proposeChange(d, { newDate: p.newDate, reason }, accountId, at);
      d.pendingChange.cascadeFrom = c.id;
      proposed.push(p);
    }
    await putCommitment(d);
  }

  // 3. Jira due dates, as the user: Jira refuses the ones they may not edit
  const movedTasks = [];
  const failedTasks = [];
  for (const t of chosenTasks) {
    const res = await api.asUser().requestJira(route`/rest/api/3/issue/${t.key}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: { duedate: t.newDue } }) });
    (res.ok ? movedTasks : failedTasks).push(t);
  }

  // 4. one summary comment for everybody
  const result = { root: { ...plan.root, reason: change.reason }, applied, proposed, skipped, tasks: movedTasks,
    releases: plan.releases };
  const told = await postChangeSetSummary(c.deliverableIssueKey, result, accountId, plan.notify);

  // 5. re-score: quietly for what the summary covered; normally for knock-ons the person left out
  //    (those really are at risk now, and their owners should hear it)
  await reevaluate(c.id, undefined, { cascade: false, quiet: true });
  for (const p of [...applied, ...proposed]) await reevaluate(p.id, undefined, { cascade: false, quiet: true });
  for (const p of left) await reevaluate(p.id, undefined, { cascade: false });

  const parts = [`Change accepted: ${c.deliverableIssueKey} is now due ${change.newDate}.`,
    applied.length ? `${applied.length} knock-on promise(s) moved.` : '',
    proposed.length ? `${proposed.length} proposed to their other side.` : '',
    movedTasks.length ? `${movedTasks.length} Jira due date(s) moved.` : '',
    failedTasks.length ? `Could not move the due date of ${failedTasks.map((t) => t.key).join(', ')} (no permission?).` : '',
    left.length ? `${left.length} left unchanged and re-scored.` : '',
    told ? 'Everyone involved was told in one comment.' : ''];
  return { ok: true, accepted: true, applied: applied.length, proposed: proposed.length, skipped: skipped.length,
    tasksMoved: movedTasks.length, tasksFailed: failedTasks.map((t) => t.key), message: parts.filter(Boolean).join(' ') };
}
