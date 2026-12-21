import React from 'react';
import { Button, ButtonGroup, Inline, Link, Lozenge, Stack, Text, User } from '@forge/react';
import { teamsOf, statusOf } from '../../engine/teams.js';
import { describeReason } from '../../engine/risk.js';

// Display pieces shared by the board's tabs.

export const STATUS = {
  breached: { label: 'Breached', appearance: 'removed' },
  at_risk: { label: 'At risk', appearance: 'moved' },
  proposed: { label: 'Awaiting confirmation', appearance: 'new' },
  on_track: { label: 'On track', appearance: 'success' },
  delivered: { label: 'Delivered', appearance: 'inprogress' },
};
export const STATUS_ORDER = ['breached', 'at_risk', 'proposed', 'on_track', 'delivered'];
const URGENCY = { critical: 'removed', high: 'moved', medium: 'inprogress', low: 'default', none: 'default' };

export const StatusLozenge = ({ status }) => {
  const s = STATUS[status] ?? STATUS.on_track;
  return <Lozenge appearance={s.appearance}>{s.label}</Lozenge>;
};
export const UrgencyLozenge = ({ u }) => (u && u.level !== 'none'
  ? <Lozenge appearance={URGENCY[u.level] ?? 'default'} isBold={u.level === 'critical'}>{`${u.level} ${u.score}`}</Lozenge>
  : <Text>–</Text>);
export const issueLink = (key) => <Link key={key} href={`/browse/${key}`}>{key}</Link>;
const n = (x) => (x ? String(x) : '–');


export const isHot = (c) => ['high', 'critical'].includes(c.urgency?.level);

export const reasonsOf = (c) => {
  if (c.confirmation !== 'confirmed') return ['waiting for the owner or a project admin to confirm'];
  if (c.urgency?.factors?.length) return c.urgency.factors;
  return (c.riskReasons ?? []).map(describeReason);
};

// ---------- commitments table ----------
// DynamicTable sorts by each cell's `key`, so sortable cells carry their sort value there.

export const commitmentHead = (showProject) => ({ cells: [
  { key: 'urgency', content: 'Urgency', isSortable: true },
  { key: 'status', content: 'Status', isSortable: true },
  { key: 'statement', content: 'Commitment' },
  { key: 'teams', content: 'Provider → waiting team', isSortable: true },
  { key: 'issue', content: 'Deliverable', isSortable: true },
  ...(showProject ? [{ key: 'project', content: 'Project', isSortable: true }] : []),
  { key: 'due', content: 'Due', isSortable: true },
  { key: 'owner', content: 'Owner' },
  { key: 'actions', content: 'Actions' },
] });

// Extra notes under a commitment's text: date moves, the owner's confidence, softer signals.
const notesOf = (c) => [
  c.slips > 0 ? `date moved ${c.slips}×` : null,
  c.confidence ? `owner confidence: ${c.confidence}` : null,
  ...(c.signals ?? []).filter((x) => x.startsWith('stale:')).map(describeReason),
  // Teamwork Graph evidence (engine/graphEvidence.js): flags first, then the code activity found
  ...(c.signals ?? []).filter((x) => x.startsWith('no_code_activity:') || x.startsWith('team_mismatch:')).map(describeReason),
  graphNote(c.graphEvidence),
].filter(Boolean);

// "graph: 2 branches, 5 commits" from the saved snapshot, when there is activity to show.
const graphNote = (ev) => {
  const a = ev?.activity;
  if (!a || !a.total) return null;
  return `graph: ${[a.branches ? `${a.branches} branch(es)` : null, a.commits ? `${a.commits} commit(s)` : null,
    a.builds ? `${a.builds} build(s)` : null].filter(Boolean).join(', ')}`;
};

export const commitmentRow = (c, { showProject, busy, onConfirm, onReevaluate, onDetails }) => {
  const status = statusOf(c);
  const { provider, recipient } = teamsOf(c);
  const slip = c.forecastDate && c.committedDate && c.forecastDate > c.committedDate;
  return { key: c.id, cells: [
    { key: c.urgency?.score ?? -1, content: <UrgencyLozenge u={c.urgency} /> },
    { key: STATUS_ORDER.indexOf(status), content: (
      <Stack space="space.050">
        <StatusLozenge status={status} />
        {c.pendingChange && <Lozenge appearance="new">Change proposed</Lozenge>}
      </Stack>
    ) },
    { key: c.id, content: (
      <Stack space="space.050">
        <Text>{c.statement}</Text>
        <Text size="small" color="color.text.subtlest">{[...reasonsOf(c), ...notesOf(c)].join(' · ')}</Text>
      </Stack>
    ) },
    { key: `${provider.name} ${recipient.name}`, content: <Text>{`${provider.name} → ${recipient.name}`}</Text> },
    { key: c.deliverableIssueKey, content: (
      <Inline space="space.050" shouldWrap>
        {issueLink(c.deliverableIssueKey)}
        {(c.dependentIssueKeys ?? []).length > 0 && <Text size="small">{`blocks ${c.dependentIssueKeys.join(', ')}`}</Text>}
      </Inline>
    ) },
    ...(showProject ? [{ key: c.projectKey, content: c.projectKey }] : []),
    { key: c.committedDate ?? '9999', content: (
      <Stack space="space.0">
        <Text>{c.committedDate ?? '–'}</Text>
        {slip && <Text size="small" color="color.text.danger">{`forecast ${c.forecastDate}`}</Text>}
      </Stack>
    ) },
    { key: 'owner', content: c.ownerId ? <User accountId={c.ownerId} /> : '' },
    { key: 'actions', content: (
      <ButtonGroup label="Commitment actions">
        {status === 'proposed' && c.canManage && (
          <Button spacing="compact" appearance="primary" isDisabled={busy} onClick={() => onConfirm(c)}>Confirm</Button>
        )}
        {c.pendingChange && c.canDecide && onDetails && (
          <Button spacing="compact" appearance="primary" isDisabled={busy} onClick={() => onDetails(c, 1)}>Review change</Button>
        )}
        {onDetails && <Button spacing="compact" isDisabled={busy} onClick={() => onDetails(c, 0)}>Details</Button>}
        <Button spacing="compact" isDisabled={busy} onClick={() => onReevaluate(c)}>Re-check</Button>
      </ButtonGroup>
    ) },
  ] };
};

// ---------- team pairs, teams, chains ----------

export const edgeHead = { cells: [
  { key: 'from', content: 'Provider team', isSortable: true }, { key: 'to', content: 'Waiting team', isSortable: true },
  { key: 'total', content: 'Commitments', isSortable: true }, { key: 'on_track', content: 'On track' },
  { key: 'at_risk', content: 'At risk', isSortable: true }, { key: 'breached', content: 'Breached', isSortable: true },
  { key: 'proposed', content: 'Awaiting confirmation' },
  { key: 'urgency', content: 'Most urgent', isSortable: true }, { key: 'due', content: 'Next due', isSortable: true },
  { key: 'issues', content: 'Deliverables' },
] };
export const edgeRow = (e) => ({ key: e.key, cells: [
  { key: e.from, content: e.from }, { key: e.to, content: e.to },
  { key: e.counts.total, content: String(e.counts.total) }, { key: 'ot', content: n(e.counts.on_track) },
  { key: e.counts.at_risk, content: n(e.counts.at_risk) }, { key: e.counts.breached, content: n(e.counts.breached) },
  { key: 'pr', content: n(e.counts.proposed) },
  { key: e.maxUrgency, content: <UrgencyLozenge u={e.mostUrgent} /> },
  { key: e.nextDue ?? '9999', content: e.nextDue ?? '' },
  { key: 'issues', content: <Inline space="space.050" shouldWrap>{[...new Set(e.commitments.map((c) => c.deliverableIssueKey))].map(issueLink)}</Inline> },
] });

export const teamHead = { cells: [
  { key: 'team', content: 'Team', isSortable: true },
  { key: 'owes', content: 'Promised to others', isSortable: true }, { key: 'owesRisk', content: 'of which at risk or breached', isSortable: true },
  { key: 'owed', content: 'Waiting on others', isSortable: true }, { key: 'owedRisk', content: 'of which at risk or breached', isSortable: true },
  { key: 'filter', content: '' },
] };
export const teamRow = (t, onFilter) => ({ key: t.key, cells: [
  { key: t.name, content: t.name },
  { key: t.owes.total, content: String(t.owes.total) }, { key: t.owes.at_risk + t.owes.breached, content: n(t.owes.at_risk + t.owes.breached) },
  { key: t.owed.total, content: String(t.owed.total) }, { key: t.owed.at_risk + t.owed.breached, content: n(t.owed.at_risk + t.owed.breached) },
  { key: 'filter', content: <Button spacing="compact" appearance="subtle" onClick={() => onFilter(t.name)}>Show only this team</Button> },
] });

export const chainHead = { cells: [
  { key: 'up', content: 'Upstream team' }, { key: 'upIssue', content: 'Its deliverable' }, { key: 'upStatus', content: 'Status' },
  { key: 'down', content: 'Depends on it' }, { key: 'downIssue', content: 'Their deliverable' },
  { key: 'downStatus', content: 'Status' }, { key: 'to', content: 'Promised to' },
] };
export const chainRow = (ch, i) => ({ key: `${ch.upstream.id}-${ch.downstream.id}-${i}`, cells: [
  { key: 'up', content: ch.upstream.team }, { key: 'upIssue', content: issueLink(ch.upstream.deliverableIssueKey) },
  { key: 'upStatus', content: <StatusLozenge status={ch.upstream.status} /> },
  { key: 'down', content: ch.downstream.team }, { key: 'downIssue', content: issueLink(ch.downstream.deliverableIssueKey) },
  { key: 'downStatus', content: <StatusLozenge status={ch.downstream.status} /> },
  { key: 'to', content: ch.downstream.recipient },
] });

// One chart row per (team pair, status) with a non-zero count.
export const chartData = (edges) => edges.slice(0, 15).flatMap((e) =>
  STATUS_ORDER.filter((s) => e.counts[s] > 0)
    .map((s) => ({ pair: `${e.from} → ${e.to}`, status: STATUS[s].label, count: e.counts[s] })));

// ---------- suggested promises (Jira Blocks links no promise covers yet) ----------

export const suggestionHead = { cells: [
  { key: 'link', content: 'Jira link', isSortable: true }, { key: 'teams', content: 'Teams' },
  { key: 'why', content: 'Why suggested' }, { key: 'date', content: 'Suggested date', isSortable: true },
  { key: 'actions', content: 'Actions' },
] };
export const suggestionRow = (s, { busy, onCreate, onDismiss }) => ({ key: s.id, cells: [
  { key: s.id, content: (
    <Stack space="space.050">
      <Inline space="space.050" alignBlock="center">{issueLink(s.deliverable)}<Text>blocks</Text>{issueLink(s.waiting)}</Inline>
      <Text size="small" color="color.text.subtlest">{`${s.deliverableSummary} → ${s.waitingSummary}`}</Text>
    </Stack>
  ) },
  { key: 'teams', content: `${s.providerTeam ?? s.ownerName ?? '?'} → ${s.recipientTeam ?? '?'}` },
  { key: 'why', content: s.why },
  { key: s.suggestedDate ?? '9999', content: s.suggestedDate ?? 'no due date' },
  { key: 'actions', content: (
    <ButtonGroup label="Suggestion actions">
      <Button spacing="compact" appearance="primary" isDisabled={busy} onClick={() => onCreate(s)}>Record promise…</Button>
      <Button spacing="compact" appearance="subtle" isDisabled={busy} onClick={() => onDismiss(s)}>Not a promise</Button>
    </ButtonGroup>
  ) },
] });
