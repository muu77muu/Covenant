import api, { route } from '@forge/api';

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

// Who may confirm a commitment or decision: the record's owner, or a project administrator
// acting as delegate (for example, the program manager).
export async function canConfirm(accountId, record) {
  if (!accountId || !record) return false;
  if (record.ownerId && record.ownerId === accountId) return true;
  return isProjectAdmin(record.projectKey);
}

// Hides statement and evidence for records whose source the user cannot see.
// A record without a sourceRef was created by the app itself and has no hidden source.
export async function redact(records) {
  return Promise.all(records.map(async (r) =>
    (!r.sourceRef || (await userCanSeeSource(r.sourceRef)))
      ? r
      : { id: r.id, type: r.type, restricted: true, risk: r.risk })); // no statement, no evidence
}
