import Resolver from '@forge/resolver';
import { commitmentsForProject } from '../adapters/store.js';
import { redact, isProjectAdmin } from '../adapters/permissions.js';
import { reevaluate } from '../triggers/evaluate.js';
import { seed, clearDemo } from '../seed/seed.js';

// Backend for the "Covenant commitments" project page (src/frontend/inbox.jsx).

const resolver = new Resolver();
const ORDER = { at_risk: 0, unknown: 1, on_track: 2 };

resolver.define('getInbox', async ({ context }) => {
  const projectKey = context.extension.project.key;
  // Most urgent first (see engine/urgency.js), then riskiest, then soonest due.
  const commitments = (await redact(await commitmentsForProject(projectKey)))
    .sort((a, b) => (b.urgency?.score ?? -1) - (a.urgency?.score ?? -1)
      || (ORDER[a.risk] ?? 3) - (ORDER[b.risk] ?? 3)
      || String(a.committedDate ?? '').localeCompare(String(b.committedDate ?? '')));
  return { projectKey, commitments, isAdmin: await isProjectAdmin(projectKey) };
});

// Re-evaluates every commitment in the project now instead of waiting for the daily job.
resolver.define('refresh', async ({ context }) => {
  const projectKey = context.extension.project.key;
  for (const c of await commitmentsForProject(projectKey)) await reevaluate(c.id);
  return { ok: true };
});

// Seeding creates Jira issues as the app, so it is limited to project administrators.
resolver.define('seedDemo', async ({ context }) => {
  const projectKey = context.extension.project.key;
  if (!(await isProjectAdmin(projectKey))) return { error: 'Only project administrators can load demo data.' };
  try { return await seed(projectKey, context.accountId); }
  catch (e) { return { error: String(e.message ?? e) }; }
});

// Deletes the demo issues and their Covenant records, so the demo can be loaded again.
resolver.define('clearDemo', async ({ context }) => {
  const projectKey = context.extension.project.key;
  if (!(await isProjectAdmin(projectKey))) return { error: 'Only project administrators can clear demo data.' };
  try { return await clearDemo(projectKey); }
  catch (e) { return { error: String(e.message ?? e) }; }
});

export const handler = resolver.getDefinitions();
