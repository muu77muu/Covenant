import { dismissedSuggestions } from '../adapters/store.js';
import { searchIssues } from '../adapters/jiraSearch.js';
import { suggestCommitments } from '../engine/suggest.js';

const ISSUE_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;

// Suggested promises: Blocks links in Jira between issues of different teams (or people, or
// projects) that no promise covers yet (engine/suggest.js). Shared by the board's Suggestions tab
// and the Rovo agent's suggest-commitments action. Reads Jira AS THE USER.
//   projectKey:  one project, or null for every project the user can see (last 90 days)
//   commitments: the commitments already tracked in that scope
export async function findSuggestions(projectKey, commitments) {
  const open = 'statusCategory != Done AND issueLinkType = "blocks"';
  const jql = projectKey ? `project = "${projectKey}" AND ${open} ORDER BY duedate ASC`
    : `${open} AND updated >= -90d ORDER BY duedate ASC`;
  const issues = await searchIssues(jql, 100);
  // Blocked issues outside the result (another project, already done) are looked up too.
  const known = new Set(issues.map((i) => i.key));
  const missing = [...new Set(issues.flatMap((i) => i.blocks))].filter((k) => !known.has(k) && ISSUE_KEY.test(k)).slice(0, 40);
  if (missing.length) issues.push(...(await searchIssues(`key in (${missing.join(',')})`, 40).catch(() => [])));
  const dismissed = await dismissedSuggestions(projectKey ?? 'global');
  return suggestCommitments(issues, commitments, dismissed);
}
