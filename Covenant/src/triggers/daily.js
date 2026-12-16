import { kvs } from '@forge/kvs';
import { commitmentsByRisk } from '../adapters/store.js';
import { reevaluate } from './evaluate.js';

export async function handler() {
  const projects = (await kvs.get('kept:projects')) ?? [];   // maintained by putCommitment
  for (const p of projects) for (const risk of ['on_track', 'unknown', 'at_risk']) {
    let cursor;
    do {
      const page = await commitmentsByRisk(p, risk, cursor);
      for (const r of page.results) await reevaluate(r.key);
      cursor = page.nextCursor;
    } while (cursor);
  }
}