import api, { route } from '@forge/api';
import { addDays } from '../engine/dates.js';

const post = (path, body) => api.asApp().requestJira(path, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  .then((r) => r.json());

export async function seed(projectKey, today = new Date().toISOString().slice(0, 10)) {
  const D = (n) => addDays(today, n);
  const existing = await findByLabel(projectKey, 'kept-demo');   // JQL search
  if (existing.length) return { error: 'demo data exists; run Reset first' }; // idempotent

  const mk = (summary, due, extra = {}) => post(route`/rest/api/3/issue`, { fields: {
    project: { key: projectKey }, issuetype: { name: 'Task' }, summary, duedate: due,
    labels: ['kept-demo'], timetracking: extra.estimate ? { remainingEstimate: extra.estimate } : undefined } });
  const pay = await mk('Payment API', D(4), { estimate: '3d' });
  const mob = await mk('Mobile payment integration', D(6), { estimate: '2d' });
  const launch = await mk('Payment launch', D(8));
  await post(route`/rest/api/3/issueLink`, { type: { name: 'Blocks' }, inwardIssue: { key: pay.key }, outwardIssue: { key: mob.key } });
  await post(route`/rest/api/3/issueLink`, { type: { name: 'Blocks' }, inwardIssue: { key: mob.key }, outwardIssue: { key: launch.key } });
  // ...comments, SEC-12, then write the proposed commitment + decisions to storage
  return { created: [pay.key, mob.key, launch.key] };
}