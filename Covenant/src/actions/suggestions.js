import { dismissedSuggestions } from '../adapters/store.js';
import { searchIssues } from '../adapters/jiraSearch.js';
import { suggestCommitments } from '../engine/suggest.js';

const ISSUE_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;

// Suggested promises: Blocks links in Jira between issues of different teams (or people, or
// projects) that no promise covers yet (engine/suggest.js). Shared by the board's Suggestions tab
// and the issue panel's suggested-promise card. Reads Jira AS THE USER.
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

// Suggested promises for ONE issue (the issue panel's "No promise covers this link yet"): the
// Blocks links from or to it that no promise covers, with every field the promise needs already
// filled in from the graph of tasks:
//   teams     Jira's Team field, a "team-<name>" label, or (when Jira has neither) the owning team
//             Teamwork Graph reports for the issue
//   date      the deliverable's due date, else the waiting issue's
//   owner     the deliverable's assignee
//   wording   "<team> will deliver <key> (<summary>) by <date>, so <team> can continue <key>."
// `filledFrom` says where each value came from, so the panel can show it. Reads Jira as the user.
//   graphTeam: async (issueKey, issueId) => team name or null (Teamwork Graph, as the user)
export async function suggestionsForIssue(issueKey, projectKey, commitments, { graphTeam } = {}) {
  if (!ISSUE_KEY.test(issueKey)) return [];
  const issues = await searchIssues(`key = "${issueKey}" OR issue in linkedIssues("${issueKey}")`, 50);
  // Teams Jira does not know: ask Teamwork Graph, for this issue and at most three linked ones.
  const teamSource = {};
  for (const i of issues) {
    if (i.team) teamSource[i.key] = 'Jira Team field';
    else if ((i.labels ?? []).some((l) => l.startsWith('team-'))) teamSource[i.key] = 'team label';
  }
  if (graphTeam) {
    const unknown = issues.filter((i) => !teamSource[i.key]).sort((a, b) => (a.key === issueKey ? -1 : b.key === issueKey ? 1 : 0)).slice(0, 4);
    for (const i of unknown) {
      const name = await graphTeam(i.key).catch(() => null);
      if (name) { i.team = name; teamSource[i.key] = 'Teamwork Graph'; }
    }
  }
  const dismissed = await dismissedSuggestions(projectKey ?? 'global');
  const byKey = new Map(issues.map((i) => [i.key, i]));
  return suggestCommitments(issues, commitments, dismissed)
    .filter((s) => s.deliverable === issueKey || s.waiting === issueKey)
    .map((s) => ({ ...s, direction: s.deliverable === issueKey ? 'blocks' : 'blocked_by',
      filledFrom: {
        providerTeam: s.providerTeam ? (teamSource[s.deliverable] ?? 'an existing promise') : null,
        recipientTeam: s.recipientTeam ? (teamSource[s.waiting] ?? 'an existing promise') : null,
        date: byKey.get(s.deliverable)?.dueDate ? `${s.deliverable}'s due date` : byKey.get(s.waiting)?.dueDate ? `${s.waiting}'s due date` : null,
        owner: s.ownerId ? `${s.deliverable}'s assignee` : null,
      } }));
}
