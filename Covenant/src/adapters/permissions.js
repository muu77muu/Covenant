import api, { route } from '@forge/api';

// Can the current user see this source? (issue or a single comment)
export async function userCanSeeSource(src) {
  const path = src.kind === 'comment'
    ? route`/rest/api/3/issue/${src.issueKey}/comment/${src.id}`
    : route`/rest/api/3/issue/${src.issueKey}?fields=summary`;
  const res = await api.asUser().requestJira(path);
  return res.ok;                                   // restricted comments return 404 to this user
}

export async function userCanEdit(issueKey) {
  const res = await api.asUser().requestJira(
    route`/rest/api/3/mypermissions?issueKey=${issueKey}&permissions=EDIT_ISSUES,ADD_COMMENTS`);
  if (!res.ok) return false;
  const { permissions } = await res.json();
  return permissions.EDIT_ISSUES?.havePermission && permissions.ADD_COMMENTS?.havePermission;
}

export async function redact(records) {
  return Promise.all(records.map(async (r) =>
    (await userCanSeeSource(r.sourceRef))
      ? r
      : { id: r.id, type: r.type, restricted: true, risk: r.risk })); // no statement, no evidence
}