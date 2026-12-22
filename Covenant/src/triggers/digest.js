import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { listProjects, commitmentsForProject } from '../adapters/store.js';
import { buildDigests, digestText } from '../engine/digest.js';

// Weekly digest (scheduledTrigger covenant-weekly-digest, and More → Send weekly digest now): one
// email per person per project with what they owe, what is owed to them and what waits for their
// answer (engine/digest.js), instead of one comment per event. Sent through Jira's own issue
// notification (POST /issue/{key}/notify), so it arrives like any Jira email, from the issue it
// is about, and only to someone who can see that issue. Project admins can turn it off per project.

const offKey = (projectKey) => `covenant:digest-off:${projectKey}`;
export const digestEnabled = async (projectKey) => !(await kvs.get(offKey(projectKey)));
export const setDigestEnabled = async (projectKey, on) => (on ? kvs.delete(offKey(projectKey)) : kvs.set(offKey(projectKey), true));

async function notify(issueKey, accountId, { subject, body }) {
  const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/notify`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ subject, textBody: body, htmlBody: `<pre>${body.replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[ch]))}</pre>`,
      to: { users: [{ accountId }], reporter: false, assignee: false, watchers: false, voters: false } }),
  });
  if (!res.ok) console.error(`Covenant: digest to ${accountId} on ${issueKey} failed (${res.status})`);
  return res.ok;
}

// Sends the digests for one project. Returns { sent, failed, people }.
export async function sendDigests(projectKey, today = new Date().toISOString().slice(0, 10)) {
  const digests = buildDigests(await commitmentsForProject(projectKey), today);
  let sent = 0; let failed = 0;
  for (const d of digests) {
    try { if (await notify(d.issueKey, d.accountId, digestText(d))) sent += 1; else failed += 1; }
    catch (e) { failed += 1; console.error('Covenant: digest failed', e); }
  }
  return { sent, failed, people: digests.length };
}

export async function handler() {
  for (const projectKey of await listProjects()) {
    if (!(await digestEnabled(projectKey))) continue;
    try { await sendDigests(projectKey); }
    catch (e) { console.error(`Covenant: weekly digest for ${projectKey} failed`, e); }
  }
}
