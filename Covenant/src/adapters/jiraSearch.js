import api, { route } from '@forge/api';
import { teamFieldId, teamFromField, resolvedOn } from './jira.js';

// Jira issue search (JQL), returning the few fields the board, the New commitment form and the
// suggestions need. As the user by default, so only issues the person can see come back; 'app' only
// for background jobs with no person behind them (the new-link prompt), whose output names no
// more than the two linked issues.
export async function searchIssues(jql, max, as = 'user') {
  const teamField = await teamFieldId();
  const fields = ['summary', 'duedate', 'status', 'assignee', 'project', 'timeestimate', 'labels', 'resolutiondate', 'issuelinks',
    'statuscategorychangedate', ...(teamField ? [teamField] : [])].join(',');
  const res = await (as === 'app' ? api.asApp() : api.asUser()).requestJira(route`/rest/api/3/search/jql?${new URLSearchParams({ jql, fields, maxResults: String(max) })}`);
  if (!res.ok) return [];
  return ((await res.json()).issues ?? []).map(({ key, fields: f }) => ({
    key, summary: f.summary, dueDate: f.duedate ?? null, status: f.status?.name ?? null, projectKey: f.project?.key,
    remainingDays: f.timeestimate != null ? Math.ceil(f.timeestimate / 3600 / 8) : null,
    assignee: f.assignee ? { accountId: f.assignee.accountId, displayName: f.assignee.displayName } : null,
    team: teamField ? teamFromField(f[teamField])?.name ?? null : null,
    // Done without a resolution counts as delivered too (see resolvedOn in adapters/jira.js)
    labels: f.labels ?? [], resolved: Boolean(resolvedOn(f)),
    // "Blocks" link: when this issue holds outwardIssue X, this issue blocks X
    blocks: (f.issuelinks ?? []).filter((l) => l.type?.name === 'Blocks' && l.outwardIssue).map((l) => l.outwardIssue.key),
  }));
}
