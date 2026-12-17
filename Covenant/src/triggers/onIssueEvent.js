import { recordsForIssue } from '../adapters/store.js';
import { fetchIssue } from '../adapters/jira.js';
import { reevaluate } from './evaluate.js';

// Runs on issue create/update/comment and issue-link create/delete events.
export async function handler(event) {
  const keys = new Set();
  if (event.issue?.key) keys.add(event.issue.key);

  // Issue-link events carry the two issue IDs rather than an issue object. Resolve each ID to a
  // key (GET /issue/{id} accepts IDs) so a new or removed "Blocks" link re-evaluates both ends.
  const link = event.issueLink;
  for (const id of [link?.sourceIssueId, link?.destinationIssueId].filter(Boolean)) {
    const issue = await fetchIssue(String(id), 'app');
    if (issue) keys.add(issue.key);
  }

  const ids = new Set();
  for (const k of keys) for (const ref of await recordsForIssue(k)) {
    // A change to the deliverable, a dependent issue or any issue downstream can change the risk.
    if (ref.recordType === 'commitment' || ref.recordType === 'commitment-impact') ids.add(ref.recordId);
  }
  for (const id of ids) await reevaluate(id);
}
