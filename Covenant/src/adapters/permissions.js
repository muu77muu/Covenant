import api, { route } from '@forge/api';
import { teamLeads } from './store.js';
import { teamsOf, teamKey } from '../engine/teams.js';

// All checks here run AS THE USER, so Jira itself decides what they may see or do.

// Can the current user see this source? (issue or a single comment)
export async function userCanSeeSource(src) {
  const path = src.kind === 'comment'
    ? route`/rest/api/3/issue/${src.issueKey}/comment/${src.id}`
    : route`/rest/api/3/issue/${src.issueKey}?fields=summary`;
  const res = await api.asUser().requestJira(path);
  return res.ok;                                   // restricted comments return 404 to this user
}

// Asks Jira which of the given permissions the current user holds; returns { KEY: boolean }.
async function myPermissions(query, keys) {
  const res = await api.asUser().requestJira(
    route`/rest/api/3/mypermissions?${query}&permissions=${keys.join(',')}`);
  if (!res.ok) return {};
  const { permissions } = await res.json();
  return Object.fromEntries(keys.map((k) => [k, Boolean(permissions?.[k]?.havePermission)]));
}

export async function userCanEdit(issueKey) {
  const p = await myPermissions(new URLSearchParams({ issueKey }), ['EDIT_ISSUES', 'ADD_COMMENTS']);
  return Boolean(p.EDIT_ISSUES && p.ADD_COMMENTS);
}

export async function isProjectAdmin(projectKey) {
  const p = await myPermissions(new URLSearchParams({ projectKey }), ['ADMINISTER_PROJECTS']);
  return Boolean(p.ADMINISTER_PROJECTS);
}

// Is this person a team lead of either side of the promise (named by a project admin on the board)?
export async function isTeamLeadFor(c, accountId) {
  if (!accountId || !c?.projectKey || c.type === 'decision') return false;
  const leads = await teamLeads(c.projectKey);
  const t = teamsOf(c);
  return [t.provider.name, t.recipient.name].some((name) => (leads[teamKey(name)]?.leads ?? []).includes(accountId));
}

// Authority over a promise beyond being its owner or requester: a project administrator, or a team
// lead of the promising or the waiting team. Used to confirm, propose and decide changes, and to
// set criticality and teams. Archiving and deleting stay with project administrators only.
export async function hasAuthority(c, accountId) {
  return (await isProjectAdmin(c.projectKey)) || isTeamLeadFor(c, accountId);
}

// Who may confirm a commitment or decision: the record's owner, a project administrator acting as
// delegate (for example, the program manager), or a lead of either team of the promise.
export async function canConfirm(accountId, record) {
  if (!accountId || !record) return false;
  if (record.ownerId && record.ownerId === accountId) return true;
  return hasAuthority(record, accountId);
}

// Hides statement and evidence for records whose source the user cannot see.
// A record without a sourceRef was created by the app itself and has no hidden source.
//
// When the user cannot open the source, the app checks whether the source still exists at all. A
// deleted comment or issue protects nothing (nobody can open it any more), so such a record is shown
// normally, marked `sourceMissing`. Only a source that exists but is closed to this user hides the
// record; the placeholder keeps just the project and the kind of source, so the board can say where
// it is and how to get access, without revealing what was promised.
export async function redact(records) {
  return Promise.all(records.map(async (r) => {
    if (!r.sourceRef || (await userCanSeeSource(r.sourceRef))) return r;
    if (!(await appCanSeeSource(r.sourceRef))) return { ...r, sourceMissing: true };
    return { id: r.id, type: r.type, restricted: true, risk: r.risk,
      projectKey: r.projectKey ?? null, sourceKind: r.sourceRef.kind === 'comment' ? 'comment' : 'issue' };
  }));
}

// Does the source still exist? Asked as the app, only after the user was refused.
async function appCanSeeSource(src) {
  const path = src.kind === 'comment'
    ? route`/rest/api/3/issue/${src.issueKey}/comment/${src.id}`
    : route`/rest/api/3/issue/${src.issueKey}?fields=summary`;
  try { return (await api.asApp().requestJira(path)).ok; } catch { return true; }   // unsure: keep it hidden
}
