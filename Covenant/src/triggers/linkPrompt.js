import { searchIssues } from '../adapters/jiraSearch.js';
import { commitmentsForProject, dismissedSuggestions, markLinkPrompted } from '../adapters/store.js';
import { suggestCommitments } from '../engine/suggest.js';
import { promptForPromise } from './notify.js';

// "When a new task is linked to another team's task, ask for a promise." Runs on Jira's
// issue-link created event. If the new link is a Blocks link between two teams (or people, or
// projects) that no promise covers, and nobody dismissed it, Covenant comments once on the
// blocking task, @mentioning its assignee (and the waiting task's), pointing at the filled-in
// promise in the issue panel. Nothing is recorded without a person.
//
// Runs as the app (an event has no user), and its comment names only the two linked issues,
// which everyone who can see the blocking issue can already see in its Links section.
//
//   link: the event payload ({ sourceIssueId, destinationIssueId, issueLinkType: { name } })
export async function promptForNewLink(link) {
  if (link?.issueLinkType?.name !== 'Blocks') return { skipped: 'not a Blocks link' };
  const ids = [link.sourceIssueId, link.destinationIssueId].map(String).filter((x) => /^\d+$/.test(x));
  if (ids.length !== 2) return { skipped: 'missing issue ids' };
  const issues = await searchIssues(`id in (${ids.join(',')})`, 2, 'app');
  if (issues.length !== 2) return { skipped: 'issues not visible to the app' };

  const projects = [...new Set(issues.map((i) => i.projectKey))];
  const commitments = (await Promise.all(projects.map(commitmentsForProject))).flat();
  const dismissed = [...new Set((await Promise.all([...projects, 'global'].map(dismissedSuggestions))).flat())];
  const [s] = suggestCommitments(issues, commitments, dismissed);
  if (!s) return { skipped: 'covered, dismissed or within one team' };

  const blocking = issues.find((i) => i.key === s.deliverable);
  if (!(await markLinkPrompted(blocking.projectKey, s.id))) return { skipped: 'already prompted' };
  const waitingAssignee = issues.find((i) => i.key === s.waiting)?.assignee?.accountId ?? null;
  await promptForPromise(s, waitingAssignee);
  return { prompted: s.id };
}
