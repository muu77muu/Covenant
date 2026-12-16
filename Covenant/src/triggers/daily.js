import { commitmentsByRisk, listProjects } from '../adapters/store.js';
import { reevaluate } from './evaluate.js';

// Daily re-evaluation catches risk that appears with the passage of time alone
// (a deadline passing, an owner forecast going stale) when no Jira event fires.
export async function handler() {
  for (const p of await listProjects()) {
    // Collect ids first: reevaluate() can change a commitment's risk, which moves it between
    // index ranges, and paging over an index while it changes would skip or repeat records.
    const ids = [];
    for (const risk of ['on_track', 'unknown', 'at_risk']) {
      let cursor;
      do {
        const page = await commitmentsByRisk(p, risk, cursor);
        ids.push(...page.results.map((r) => r.key));
        cursor = page.nextCursor;
      } while (cursor);
    }
    for (const id of ids) {
      try { await reevaluate(id); }
      catch (e) { console.error(`daily re-evaluation of ${id} failed`, e); }  // one bad record must not stop the run
    }
  }
}
