import Resolver from '@forge/resolver';
import { isProjectAdmin } from '../adapters/permissions.js';
import { defineBoard } from './board.js';
import { seed, clearDemo } from '../seed/seed.js';

// Backend for the "Covenant cross-team commitments" project page (src/frontend/inbox.jsx):
// the operator board scoped to this project, plus demo data for administrators.

const resolver = new Resolver();
defineBoard(resolver, (context) => context.extension.project.key);   // getBoard, createCommitment, ...

// Seeding creates Jira issues as the app, so it is limited to project administrators.
// Runs in steps (issues, commitments, evaluate in batches): see src/seed/seed.js.
resolver.define('seedDemo', async ({ payload, context }) => {
  const projectKey = context.extension.project.key;
  if (!(await isProjectAdmin(projectKey))) return { error: 'Only project administrators can load demo data.' };
  try { return await seed(projectKey, context.accountId, payload ?? {}); }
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
