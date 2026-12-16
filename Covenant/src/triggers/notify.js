import api, { route } from '@forge/api';

export async function notifyStateChange(c) {
  if (c.lastNotified === `${c.risk}:${c.riskReasons.join(',')}`) return;  // dedupe
  const body = { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [
    { type: 'text', text: `Covenant: commitment to ${c.recipientTeam ?? 'another team'} is at risk (${c.riskReasons.join(', ')}). ` },
    { type: 'text', text: 'Open the Covenant panel on this issue to investigate.' } ] }] };
  const res = await api.asApp().requestJira(route`/rest/api/3/issue/${c.deliverableIssueKey}/comment`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body }) });
  if (!res.ok) { console.error(`Covenant: risk comment on ${c.deliverableIssueKey} failed (${res.status})`); return; } // retry next run
  c.lastNotified = `${c.risk}:${c.riskReasons.join(',')}`;
}