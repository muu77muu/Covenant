import api, { route } from '@forge/api';

export async function notifyStateChange(c) {
  if (c.lastNotified === `${c.risk}:${c.riskReasons.join(',')}`) return;  // dedupe
  const body = { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [
    { type: 'text', text: `Kept: commitment to ${c.recipientTeam} is at risk (${c.riskReasons.join(', ')}). ` },
    { type: 'text', text: 'Open the Kept panel on this issue to investigate.' } ] }] };
  await api.asApp().requestJira(route`/rest/api/3/issue/${c.deliverableIssueKey}/comment`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body }) });
  c.lastNotified = `${c.risk}:${c.riskReasons.join(',')}`;
}