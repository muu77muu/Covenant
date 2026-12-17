import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Button, ButtonGroup, DynamicTable, EmptyState, Heading, Inline, Link, Lozenge, SectionMessage, Spinner, Stack, Text,
} from '@forge/react';
import { invoke } from '@forge/bridge';

// "Covenant cross-team commitments" project page: every commitment in the project, most urgent first.

const RISK = {
  at_risk:  { label: 'At risk',  appearance: 'removed' },
  on_track: { label: 'On track', appearance: 'success' },
  unknown:  { label: 'Unknown',  appearance: 'default' },
};

const URGENCY = { critical: 'removed', high: 'moved', medium: 'inprogress', low: 'default', none: 'default' };
const UrgencyLozenge = ({ u }) => (u && u.level !== 'none'
  ? <Lozenge appearance={URGENCY[u.level] ?? 'default'} isBold={u.level === 'critical'}>{`${u.level} ${u.score}`}</Lozenge>
  : '–');

// Plain-language reasons (mirrors describeReason in src/engine/risk.js).
const REASON = {
  forecast_slip: (n) => `forecast is ${n} day(s) after the committed date`,
  downstream_conflict: () => 'work that depends on it becomes late',
  deadline_passed: () => 'the committed date has passed without delivery',
  delivered_late: () => 'delivered after the committed date',
  delivered: () => 'delivered on time',
  no_current_forecast: () => 'no due date or owner forecast to check against',
  not_confirmed: () => 'waiting for the owner or a project admin to confirm',
};
const describe = (code) => { const [k, n] = String(code).split(':'); return REASON[k] ? REASON[k](n) : code; };

const head = { cells: [
  { key: 'urgency', content: 'Urgency' }, { key: 'risk', content: 'Risk' }, { key: 'statement', content: 'Commitment' }, { key: 'issue', content: 'Deliverable' },
  { key: 'to', content: 'To' }, { key: 'date', content: 'Committed' }, { key: 'status', content: 'Status' },
  { key: 'reasons', content: 'Reasons' },
] };

const row = (c) => {
  if (c.restricted) {
    return { key: c.id, cells: [
      { key: 'urgency', content: '' },
      { key: 'risk', content: <Lozenge appearance={(RISK[c.risk] ?? RISK.unknown).appearance}>{(RISK[c.risk] ?? RISK.unknown).label}</Lozenge> },
      { key: 'statement', content: <Text>Restricted: you cannot view its source</Text> },
      ...['issue', 'to', 'date', 'status', 'reasons'].map((key) => ({ key, content: '' })),
    ] };
  }
  const proposed = c.confirmation !== 'confirmed';
  const r = proposed ? { label: 'Awaiting confirmation', appearance: 'new' } : (RISK[c.risk] ?? RISK.unknown);
  const reasons = proposed ? ['waiting for the owner or a project admin to confirm']
    : (c.urgency?.factors?.length ? c.urgency.factors : (c.riskReasons ?? []).map(describe));
  return { key: c.id, cells: [
    { key: 'urgency', content: <UrgencyLozenge u={c.urgency} /> },
    { key: 'risk', content: <Lozenge appearance={r.appearance}>{r.label}</Lozenge> },
    { key: 'statement', content: c.statement },
    { key: 'issue', content: <Link href={`/browse/${c.deliverableIssueKey}`}>{c.deliverableIssueKey}</Link> },
    { key: 'to', content: c.recipientTeam ?? '' },
    { key: 'date', content: c.committedDate },
    { key: 'status', content: `${c.confirmation}${c.lifecycle && c.lifecycle !== 'open' ? ` · ${c.lifecycle}` : ''}` },
    { key: 'reasons', content: reasons.join(' · ') },
  ] };
};

const App = () => {
  const [data, setData] = useState(null);
  const [message, setMessage] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = () => invoke('getInbox').then(setData).catch((e) => setMessage({ type: 'error', text: String(e) }));
  useEffect(() => { load(); }, []);

  const run = async (name, done) => {
    setBusy(true); setMessage(null);
    try {
      const r = await invoke(name);
      setMessage(r?.error ? { type: 'error', text: r.error } : { type: 'success', text: done(r) });
      await load();
    } catch (e) { setMessage({ type: 'error', text: String(e) }); }
    setBusy(false);
  };

  if (!data && !message) return <Spinner label="Loading commitments" />;
  const atRisk = data?.commitments.filter((c) => c.risk === 'at_risk').length ?? 0;
  const urgent = data?.commitments.filter((c) => ['critical', 'high'].includes(c.urgency?.level)).length ?? 0;

  return (
    <Stack space="space.200">
      <Inline spread="space-between" alignBlock="center">
        <Heading as="h2">Covenant commitments{data ? ` · ${data.projectKey}` : ''}</Heading>
        <ButtonGroup>
          <Button isDisabled={busy} onClick={() => run('refresh', () => 'Re-evaluated all commitments.')}>Re-evaluate now</Button>
          {data?.isAdmin && (
            <Button isDisabled={busy} onClick={() => run('seedDemo', (r) => `Demo created: ${r.created.join(', ')}. Two commitments are already confirmed and scored; confirm the third on ${r.created[2]}. See Apps → Covenant team dependencies for the map.`)}>
              Load demo data
            </Button>
          )}
          {data?.isAdmin && (
            <Button isDisabled={busy} appearance="subtle" onClick={() => run('clearDemo', (r) =>
              `Demo cleared: ${r.deletedIssues.length} issue(s), ${r.commitments} commitment(s), ${r.decisions} decision(s) removed.`
              + (r.failedIssues.length ? ` Could not delete ${r.failedIssues.join(', ')}; delete them by hand.` : ''))}>
              Clear demo data
            </Button>
          )}
        </ButtonGroup>
      </Inline>
      {message && <SectionMessage appearance={message.type}><Text>{message.text}</Text></SectionMessage>}
      {busy && <Spinner size="small" label="Working" />}
      {data && data.commitments.length === 0 && (
        <EmptyState header="No commitments yet"
          description="Ask the Covenant agent in Rovo to capture a commitment from a Jira comment, or load the demo data." />
      )}
      {data && data.commitments.length > 0 && (
        <Stack space="space.100">
          <Text>{data.commitments.length} commitment(s), {atRisk} at risk, {urgent} high or critical urgency.</Text>
          <DynamicTable head={head} rows={data.commitments.map(row)} rowsPerPage={20} />
        </Stack>
      )}
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
