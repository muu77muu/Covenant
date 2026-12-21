import { createHash } from 'node:crypto';
import { teamsOf, statusOf, teamSlug } from './teams.js';
import { describeReason } from './risk.js';
import { slipCount } from './history.js';

// How a Covenant promise looks inside Teamwork Graph (written by src/adapters/graphConnector.js).
//
// Each commitment becomes one `atlassian:document` object:
//   - its text says who promised what to whom, by when, and how it is going, so Rovo Search and
//     Rovo Chat can answer "what has Platform promised the mobile team?" or "which promises for the
//     v3.0 launch are at risk?";
//   - `associations` link it to the deliverable and the waiting Jira issues, so the graph knows the
//     promise is about those work items (and Rovo can surface it from them);
//   - `permissions` let only the people involved see it (owner, who recorded it, who confirmed it,
//     who proposed a change). A Forge variable can widen that to everyone on the site.
//
// Pure (no Forge calls), so it can be unit tested.

export const OBJECT_TYPE = 'atlassian:document';
export const OBJECT_PREFIX = 'covenant-commitment:';   // external id = prefix + commitment id

const STATUS_WORDS = {
  on_track: 'on track', at_risk: 'at risk', breached: 'breached (the date passed)',
  delivered: 'delivered', proposed: 'awaiting confirmation',
};

const clip = (s, n) => (String(s ?? '').length > n ? `${String(s).slice(0, n - 1)}…` : String(s ?? ''));

// Everyone who should see the promise in Rovo Search: the people Covenant knows are part of it.
export function involvedPeople(c) {
  return [...new Set([c.ownerId, c.capturedBy, c.confirmedBy, c.pendingChange?.proposedBy]
    .filter((v) => typeof v === 'string' && v))];
}

// The searchable text of a promise. Plain sentences: this is what Rovo reads.
export function documentText(c) {
  const { provider, recipient } = teamsOf(c);
  const status = statusOf(c);
  const lines = [
    `${provider.name} promised ${recipient.name}: ${c.statement}`,
    `Committed date: ${c.committedDate ?? 'not set'}. Status: ${STATUS_WORDS[status] ?? status}.`,
    `Deliverable: ${c.deliverableIssueKey}.`
      + ((c.dependentIssueKeys ?? []).length ? ` Work waiting on it: ${c.dependentIssueKeys.join(', ')}.` : ''),
  ];
  const reasons = (c.riskReasons ?? []).filter((r) => r !== 'not_confirmed');
  if (reasons.length) lines.push(`Why: ${reasons.map(describeReason).join('; ')}.`);
  if (c.forecast?.date && c.forecast.date !== c.committedDate) lines.push(`Forecast: ${c.forecast.date}.`);
  const late = (c.impact ?? []).filter((i) => (i.days ?? 0) > 0);
  if (late.length) lines.push(`Late because of it: ${late.map((i) => `${i.issueKey} by ${i.days} day(s)`).join(', ')}.`);
  if ((c.releases ?? []).length) lines.push(`Release: ${c.releases.map((r) => r.name).join(', ')}.`);
  if (c.criticality && c.criticality !== 'normal') lines.push(`Criticality: ${c.criticality}.`);
  if (c.pendingChange) {
    const ch = c.pendingChange;
    lines.push(`A change is waiting for an answer: ${[ch.newDate ? `new date ${ch.newDate}` : null,
      ch.newStatement ? `new wording "${ch.newStatement}"` : null].filter(Boolean).join(', ')} (${ch.reason}).`);
  }
  const slips = slipCount(c);
  if (slips) lines.push(`The date has moved ${slips} time(s).`);
  if (c.confidence) lines.push(`Owner confidence: ${c.confidence}${c.confidenceNote ? ` (${c.confidenceNote})` : ''}.`);
  return lines.join('\n');
}

// The Teamwork Graph object for one commitment.
//   siteUrl            https://<site>.atlassian.net (for the object's link), or null
//   shareWithWorkspace true: anyone on the site may find it; false: only the people involved
//   now                ISO time of this write (also drives updateSequenceNumber, which must grow)
export function commitmentDocument(c, { siteUrl = null, shareWithWorkspace = false, now = new Date().toISOString() } = {}) {
  const { provider, recipient } = teamsOf(c);
  const status = statusOf(c);
  const people = involvedPeople(c);
  const principals = shareWithWorkspace || !people.length
    ? [{ type: 'ATLASSIAN_WORKSPACE' }]
    // id and atlassianAccountId both carry the Atlassian account id; the connector also maps each
    // id to its account (graph.mapUsers), so the permission check can resolve it either way.
    : people.map((id) => ({ type: 'USER', id, atlassianAccountId: id }));
  const issueKeys = [...new Set([c.deliverableIssueKey, ...(c.dependentIssueKeys ?? [])].filter(Boolean))];
  return {
    schemaVersion: '1.0',
    id: `${OBJECT_PREFIX}${c.id}`,
    updateSequenceNumber: Date.parse(now),
    displayName: clip(`Promise: ${provider.name} → ${recipient.name}: ${c.statement}`, 250),
    description: clip(`${STATUS_WORDS[status] ?? status} · due ${c.committedDate ?? 'not set'} · ${c.deliverableIssueKey}`, 250),
    url: siteUrl ? `${siteUrl.replace(/\/$/, '')}/browse/${c.deliverableIssueKey}` : `https://covenant.invalid/${c.id}`,
    createdAt: c.capturedAt ?? c.confirmedAt ?? now,
    lastUpdatedAt: now,
    ...(c.capturedBy ? { createdBy: { externalId: c.capturedBy, accountId: c.capturedBy } } : {}),
    ...(c.ownerId ? { owners: [{ externalId: c.ownerId, accountId: c.ownerId }] } : {}),
    permissions: [{ accessControls: [{ principals }] }],
    associations: { lastUpdatedAt: now, set: [{ associationType: 'issueIdOrKeys', values: issueKeys }] },
    [OBJECT_TYPE]: {
      type: { category: 'DOCUMENT', mimeType: 'text/plain' },
      content: { mimeType: 'text/plain', text: documentText(c) },
      labels: ['covenant-promise', `status-${status}`, ...[provider, recipient].filter((t) => t.known)
        .map((t) => `team-${teamSlug(t.name)}`)].slice(0, 10),
    },
  };
}

// A hash of what the object says (not when it was written), so a save that changes nothing
// searchable does not send anything to the graph.
export function documentFingerprint(doc) {
  // createdAt is left out too: older records have no capture time, so it falls back to "now".
  const { updateSequenceNumber, lastUpdatedAt, createdAt, associations, ...rest } = doc;
  return createHash('sha256').update(JSON.stringify({ ...rest, links: associations?.set })).digest('hex').slice(0, 32);
}
