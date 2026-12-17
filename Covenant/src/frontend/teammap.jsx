import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Button, DynamicTable, EmptyState, Heading, HorizontalStackBarChart, Inline, Link, Lozenge, SectionMessage,
  Spinner, Stack, Text,
} from '@forge/react';
import { invoke } from '@forge/bridge';

// "Covenant team dependencies" global page: who has promised what to whom across every project,
// how healthy those promises are, and which promises depend on other promises.

const STATUS = {
  on_track: { label: 'On track', appearance: 'success' },
  at_risk: { label: 'At risk', appearance: 'moved' },
  breached: { label: 'Breached', appearance: 'removed' },
  unknown: { label: 'Unknown', appearance: 'default' },
  delivered: { label: 'Delivered', appearance: 'success' },
  proposed: { label: 'Awaiting confirmation', appearance: 'new' },
};
const URGENCY = { critical: 'removed', high: 'moved', medium: 'inprogress', low: 'default', none: 'default' };

const StatusLozenge = ({ status }) => {
  const s = STATUS[status] ?? STATUS.unknown;
  return <Lozenge appearance={s.appearance}>{s.label}</Lozenge>;
};
const issueLink = (key) => <Link key={key} href={`/browse/${key}`}>{key}</Link>;
const n = (x) => (x ? String(x) : '–');

const edgeHead = { cells: [
  { key: 'from', content: 'Provider team', isSortable: true }, { key: 'to', content: 'Waiting team', isSortable: true },
  { key: 'total', content: 'Commitments', isSortable: true }, { key: 'on_track', content: 'On track' },
  { key: 'at_risk', content: 'At risk', isSortable: true }, { key: 'breached', content: 'Breached', isSortable: true },
  { key: 'unknown', content: 'Unknown' }, { key: 'proposed', content: 'Awaiting confirmation' }, { key: 'urgency', content: 'Most urgent', isSortable: true },
  { key: 'due', content: 'Next due', isSortable: true }, { key: 'issues', content: 'Deliverables' },
] };
const edgeRow = (e) => ({ key: e.key, cells: [
  { key: 'from', content: e.from }, { key: 'to', content: e.to },
  { key: 'total', content: String(e.counts.total) }, { key: 'on_track', content: n(e.counts.on_track) },
  { key: 'at_risk', content: n(e.counts.at_risk) }, { key: 'breached', content: n(e.counts.breached) },
  { key: 'unknown', content: n(e.counts.unknown) }, { key: 'proposed', content: n(e.counts.proposed) },
  { key: 'urgency', content: e.mostUrgent && e.mostUrgent.level !== 'none'
    ? <Lozenge appearance={URGENCY[e.mostUrgent.level] ?? 'default'}>{`${e.mostUrgent.level} ${e.mostUrgent.score}`}</Lozenge> : '' },
  { key: 'due', content: e.nextDue ?? '' },
  { key: 'issues', content: <Inline space="space.050" shouldWrap>{[...new Set(e.commitments.map((c) => c.deliverableIssueKey))].map(issueLink)}</Inline> },
] });

const teamHead = { cells: [
  { key: 'team', content: 'Team', isSortable: true },
  { key: 'owes', content: 'Promised to others', isSortable: true }, { key: 'owesRisk', content: 'of which at risk or breached', isSortable: true },
  { key: 'owed', content: 'Waiting on others', isSortable: true }, { key: 'owedRisk', content: 'of which at risk or breached', isSortable: true },
] };
const teamRow = (t) => ({ key: t.key, cells: [
  { key: 'team', content: t.name },
  { key: 'owes', content: String(t.owes.total) }, { key: 'owesRisk', content: n(t.owes.at_risk + t.owes.breached) },
  { key: 'owed', content: String(t.owed.total) }, { key: 'owedRisk', content: n(t.owed.at_risk + t.owed.breached) },
] });

const chainHead = { cells: [
  { key: 'up', content: 'Upstream team' }, { key: 'upIssue', content: 'Its deliverable' }, { key: 'upStatus', content: 'Status' },
  { key: 'down', content: 'Depends on it' }, { key: 'downIssue', content: 'Their deliverable' },
  { key: 'downStatus', content: 'Status' }, { key: 'to', content: 'Promised to' },
] };
const chainRow = (ch, i) => ({ key: `${ch.upstream.id}-${ch.downstream.id}-${i}`, cells: [
  { key: 'up', content: ch.upstream.team }, { key: 'upIssue', content: issueLink(ch.upstream.deliverableIssueKey) },
  { key: 'upStatus', content: <StatusLozenge status={ch.upstream.status} /> },
  { key: 'down', content: ch.downstream.team }, { key: 'downIssue', content: issueLink(ch.downstream.deliverableIssueKey) },
  { key: 'downStatus', content: <StatusLozenge status={ch.downstream.status} /> },
  { key: 'to', content: ch.downstream.recipient },
] });

// One chart row per (team pair, status) with a non-zero count.
const chartData = (edges) => edges.slice(0, 15).flatMap((e) =>
  ['on_track', 'at_risk', 'breached', 'unknown', 'delivered', 'proposed']
    .filter((s) => e.counts[s] > 0)
    .map((s) => ({ pair: `${e.from} → ${e.to}`, status: STATUS[s].label, count: e.counts[s] })));

const App = () => {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    setBusy(true);
    try {
      const r = await invoke('getTeamMap');
      if (r?.error) setError(r.error); else { setData(r); setError(null); }
    } catch (e) { setError(String(e)); }
    setBusy(false);
  };
  useEffect(() => { load(); }, []);

  if (!data && !error) return <Spinner label="Loading team dependencies" />;
  const atRisk = data ? data.edges.reduce((s, e) => s + e.counts.at_risk + e.counts.breached, 0) : 0;

  return (
    <Stack space="space.300">
      <Inline spread="space-between" alignBlock="center">
        <Heading as="h2">Team dependencies</Heading>
        <Button isDisabled={busy} onClick={load}>Refresh</Button>
      </Inline>
      {error && <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>}
      {data && data.edges.length === 0 && (
        <EmptyState header="No commitments yet"
          description="Confirm commitments in the Covenant panel on a Jira issue, or load the demo data from a project's Covenant page." />
      )}
      {data && data.edges.length > 0 && (
        <Stack space="space.300">
          <Text>
            {data.totals.commitments} confirmed commitment(s) between {data.teams.length} team(s); {atRisk} at risk or breached.
            {data.totals.proposed ? ` ${data.totals.proposed} more waiting for confirmation (shown as "Awaiting confirmation").` : ''}
            {data.totals.hidden ? ` ${data.totals.hidden} commitment(s) hidden because you cannot view their source.` : ''}
          </Text>
          <HorizontalStackBarChart title="Commitments between teams" subtitle="Provider → waiting team, by status"
            data={chartData(data.edges)} xAccessor="pair" yAccessor="count" colorAccessor="status"
            height={Math.max(200, Math.min(15, data.edges.length) * 48 + 120)} />
          <Stack space="space.100">
            <Heading as="h3">Who owes whom</Heading>
            <DynamicTable head={edgeHead} rows={data.edges.map(edgeRow)} rowsPerPage={20} label="Commitments between teams" />
          </Stack>
          <Stack space="space.100">
            <Heading as="h3">Teams</Heading>
            <DynamicTable head={teamHead} rows={data.teams.map(teamRow)} rowsPerPage={20} label="Commitments per team" />
          </Stack>
          <Stack space="space.100">
            <Heading as="h3">Commitment chains</Heading>
            <Text>A promise depends on another when the other team's deliverable blocks it in Jira.</Text>
            {data.chains.length
              ? <DynamicTable head={chainHead} rows={data.chains.map(chainRow)} rowsPerPage={20} label="Commitment chains" />
              : <Text>No commitment depends on another one yet.</Text>}
          </Stack>
        </Stack>
      )}
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
