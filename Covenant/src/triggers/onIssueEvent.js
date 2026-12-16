import { recordsForIssue } from '../adapters/store.js';
import { reevaluate } from './evaluate.js';

export async function handler(event) {
  const keys = new Set();
  if (event.issue?.key) keys.add(event.issue.key);
  // issuelink events carry source/destination issue ids rather than an issue object:
  // log one payload in `forge logs`, then map ids to keys here.
  const ids = new Set();
  for (const k of keys) for (const ref of await recordsForIssue(k)) {
    if (ref.recordType === 'commitment') ids.add(ref.recordId);
  }
  for (const id of ids) await reevaluate(id);
}