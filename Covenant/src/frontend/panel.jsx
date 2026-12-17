import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box, Button, ButtonGroup, DatePicker, Heading, Inline, Lozenge, SectionMessage, Select, Spinner, Stack, Strong, Text,
  Textfield, User, UserPicker,
} from '@forge/react';
import { invoke } from '@forge/bridge';

// "Covenant" issue panel: shows the commitments and decisions that govern this issue, lets the owner
// update their forecast, lets the owner / a project admin confirm proposals, and lets someone with
// edit rights approve a recovery proposal (which yields the execution id for the Rovo agent).

const RISK = {
  at_risk:  { label: 'At risk',  appearance: 'removed' },
  on_track: { label: 'On track', appearance: 'success' },
  unknown:  { label: 'Unknown',  appearance: 'default' },
};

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
const describeReason = (code) => { const [k, n] = String(code).split(':'); return REASON[k] ? REASON[k](n) : code; };

const RiskLozenge = ({ risk }) => {
  const r = RISK[risk] ?? RISK.unknown;
  return <Lozenge appearance={r.appearance}>{r.label}</Lozenge>;
};

const Interventions = ({ items, onAction }) => (
  <Stack space="space.100">
    {items.map((iv) => (
      <Box key={iv.id} padding="space.100" xcss={{ backgroundColor: 'color.background.neutral', borderRadius: 'border.radius' }}>
        <Stack space="space.050">
          <Inline space="space.100" alignBlock="center">
            <Strong>{iv.change?.type}</Strong>
            <Lozenge appearance={iv.status === 'done' ? 'success' : iv.status === 'proposed' ? 'new' : 'default'}>
              {iv.status}
            </Lozenge>
          </Inline>
          <Text>Compliance: {iv.evaluation?.compliance?.result ?? 'n/a'}
            {iv.evaluation?.requiresRenegotiation ? ' · needs renegotiation with the recipient team' : ''}</Text>
          {iv.status === 'approved' && <Text>Execution id: <Strong>{iv.executionId}</Strong> (give this to the Covenant agent)</Text>}
          {iv.reason && <Text>Reason: {iv.reason}</Text>}
          {iv.status === 'proposed' && (
            <ButtonGroup>
              <Button appearance="primary" onClick={() => onAction('approve', { interventionId: iv.id })}>Approve</Button>
              <Button onClick={() => onAction('rejectProposal', { interventionId: iv.id })}>Reject</Button>
            </ButtonGroup>
          )}
        </Stack>
      </Box>
    ))}
  </Stack>
);

// Urgency: one explainable score per commitment (see src/engine/urgency.js).
const URGENCY = {
  critical: 'removed', high: 'moved', medium: 'inprogress', low: 'default', none: 'default',
};
const CRITICALITY_OPTIONS = ['low', 'normal', 'high', 'critical'].map((v) => ({ label: v, value: v }));

const Urgency = ({ c, onAction }) => {
  const [criticality, setCriticality] = useState(c.criticality ?? 'normal');
  const [contact, setContact] = useState(undefined);
  const u = c.urgency;
  const sent = Object.entries(c.escalations ?? {});
  return (
    <Stack space="space.050">
      <Heading as="h5">Urgency</Heading>
      {u && u.level !== 'none' ? (
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Lozenge appearance={URGENCY[u.level] ?? 'default'} isBold={u.level === 'critical'}>{`${u.level} · ${u.score}/100`}</Lozenge>
          <Text>{(u.factors ?? []).join(' · ')}</Text>
        </Inline>
      ) : <Text>{c.confirmation !== 'confirmed' ? 'Scored once the commitment is confirmed.' : 'Not scored yet.'}</Text>}
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <Text>Criticality: <Strong>{c.criticality ?? 'normal'}</Strong></Text>
        <Text>Escalation contact:</Text>
        {c.escalationContactId ? <User accountId={c.escalationContactId} /> : <Text>project lead</Text>}
      </Inline>
      {sent.length > 0 && (
        <Text>Escalations sent: {sent.map(([k, at]) => `${k.split(':')[0]} (${at.slice(0, 10)})`).join(', ')}</Text>
      )}
      {c.canManage && (
        <Stack space="space.100">
          <Stack space="space.050">
            <Select options={CRITICALITY_OPTIONS} spacing="compact"
              value={CRITICALITY_OPTIONS.find((o) => o.value === criticality)}
              onChange={(o) => setCriticality(o?.value ?? 'normal')} />
            <Button spacing="compact" isDisabled={criticality === (c.criticality ?? 'normal')}
              onClick={() => onAction('setUrgencySettings', { id: c.id, criticality })}>Set criticality</Button>
          </Stack>
          <UserPicker label="Escalation contact" name={`escalation-${c.id}`} placeholder="Default: project lead"
            onChange={(user) => setContact(user?.id ?? null)} />
          <ButtonGroup>
            <Button spacing="compact" isDisabled={contact === undefined}
              onClick={() => onAction('setUrgencySettings', { id: c.id, escalationContactId: contact })}>Save contact</Button>
            {c.escalationContactId && (
              <Button spacing="compact" appearance="subtle"
                onClick={() => onAction('setUrgencySettings', { id: c.id, escalationContactId: null })}>Use project lead</Button>
            )}
          </ButtonGroup>
        </Stack>
      )}
    </Stack>
  );
};

// Who promised and who is waiting, where each name came from, and the commitments this one depends on.
const Teams = ({ c, onAction }) => {
  const t = c.teams;
  const [provider, setProvider] = useState(c.providerTeam ?? '');
  const [recipient, setRecipient] = useState(c.recipientTeam ?? '');
  if (!t) return null;
  const graphTeam = c.teamworkGraph?.owningTeams?.[0]?.name;
  const suggestions = [...new Set([c.jiraProviderTeam?.name, graphTeam].filter((x) => x && x !== c.providerTeam))];
  const source = (side) => (side.source ? ` (${side.source})` : '');
  return (
    <Stack space="space.050">
      <Heading as="h5">Teams</Heading>
      <Text>
        <Strong>{t.provider.name}</Strong>{source(t.provider)} promised this to <Strong>{t.recipient.name}</Strong>{source(t.recipient)}
      </Text>
      {(c.upstream ?? []).map((u) => (
        <Inline key={u.id} space="space.100" alignBlock="center" shouldWrap>
          <Text>Depends on {u.team}'s commitment on {u.deliverableIssueKey}</Text>
          <Lozenge appearance={u.status === 'at_risk' || u.status === 'breached' ? 'removed' : u.status === 'on_track' ? 'success' : 'default'}>
            {u.status.replace('_', ' ')}
          </Lozenge>
        </Inline>
      ))}
      {c.canManage && (
        <Stack space="space.050">
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Textfield isCompact width={180} placeholder="Providing team" value={provider}
              onChange={(e) => setProvider(e.target.value)} />
            <Textfield isCompact width={180} placeholder="Waiting team" value={recipient}
              onChange={(e) => setRecipient(e.target.value)} />
            <Button spacing="compact"
              isDisabled={provider === (c.providerTeam ?? '') && recipient === (c.recipientTeam ?? '')}
              onClick={() => onAction('setTeams', { id: c.id, providerTeam: provider, recipientTeam: recipient })}>Save teams</Button>
          </Inline>
          {suggestions.length > 0 && (
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Text>Use providing team:</Text>
              {suggestions.map((name) => (
                <Button key={name} spacing="compact" appearance="subtle"
                  onClick={() => onAction('setTeams', { id: c.id, providerTeam: name })}>
                  {name === graphTeam ? `${name} (Teamwork Graph)` : `${name} (Jira Team field)`}
                </Button>
              ))}
            </Inline>
          )}
        </Stack>
      )}
    </Stack>
  );
};

// Teamwork Graph context for the deliverable: who owns it and whether code is moving on it.
const TeamworkGraph = ({ twg }) => {
  if (!twg) return null;
  if (!twg.configured) return <Text>Teamwork Graph: not configured for this site.</Text>;
  const teams = (twg.owningTeams ?? []).map((t) => t.name ?? t.id).join(', ');
  const a = twg.activity;
  return (
    <Stack space="space.050">
      <Heading as="h5">Teamwork Graph</Heading>
      <Text>Owning team: <Strong>{teams || 'none linked'}</Strong></Text>
      {a && (a.total > 0
        ? <Text>Linked code activity: {a.branches} branch(es), {a.commits}{a.truncated ? '+' : ''} commit(s), {a.builds} build(s)</Text>
        : <Lozenge appearance="moved">No linked code activity yet</Lozenge>)}
      {(twg.errors ?? []).length > 0 && <Text>Some graph data could not be loaded: {twg.errors.join('; ')}</Text>}
    </Stack>
  );
};

const Commitment = ({ c, me, onAction }) => {
  const [forecast, setForecast] = useState(c.forecastDate ?? '');
  if (c.restricted) {
    return <SectionMessage appearance="warning"><Text>A commitment on this issue comes from a source you cannot view.</Text></SectionMessage>;
  }
  return (
    <Box padding="space.150" xcss={{ borderColor: 'color.border', borderWidth: 'border.width', borderStyle: 'solid', borderRadius: 'border.radius' }}>
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center">
          {c.confirmation === 'confirmed' ? <RiskLozenge risk={c.risk} /> : <Lozenge appearance="new">Awaiting confirmation</Lozenge>}
          <Lozenge appearance={c.confirmation === 'confirmed' ? 'success' : 'moved'}>{c.confirmation}</Lozenge>
          {c.lifecycle && c.lifecycle !== 'open' && <Lozenge>{c.lifecycle}</Lozenge>}
        </Inline>
        {['high', 'critical'].includes(c.urgency?.level) && c.confirmation === 'confirmed' && (
          <SectionMessage appearance={c.urgency.level === 'critical' ? 'error' : 'warning'}
            title={`${c.urgency.level === 'critical' ? 'Critical' : 'High'} urgency (${c.urgency.score}/100)`}>
            <Text>{(c.urgency.factors ?? []).join(' · ')}</Text>
          </SectionMessage>
        )}
        <Text>{c.statement}</Text>
        <Text>To <Strong>{c.recipientTeam ?? 'unspecified team'}</Strong> by <Strong>{c.committedDate}</Strong>
          {c.forecast ? ` · forecast ${c.forecast.date} (${c.forecast.source})` : ''}</Text>
        {c.confirmation !== 'confirmed'
          ? <Text>Covenant starts tracking risk once the owner or a project admin confirms this commitment.</Text>
          : (c.riskReasons ?? []).length > 0 && <Text>Why: {c.riskReasons.map(describeReason).join(' · ')}</Text>}
        {(c.impact ?? []).filter((i) => i.days).map((i) => (
          <Text key={i.issueKey}>{i.issueKey}: {i.days} day(s) late ({i.kind})</Text>
        ))}
        <Teams c={c} onAction={onAction} />
        <Urgency c={c} onAction={onAction} />
        <TeamworkGraph twg={c.teamworkGraph} />
        {c.renegotiationPending && <SectionMessage appearance="warning"><Text>An approved recovery changes the deliverable date: renegotiate with {c.recipientTeam}.</Text></SectionMessage>}

        {c.confirmation !== 'confirmed' && (
          <Button appearance="primary" onClick={() => onAction('confirmRecord', { id: c.id, type: 'commitment' })}>Confirm commitment</Button>
        )}
        {c.ownerId === me && (
          <Inline space="space.100" alignBlock="end">
            <DatePicker value={forecast} onChange={setForecast} />
            <Button isDisabled={!forecast} onClick={() => onAction('setForecast', { id: c.id, date: forecast })}>Update my forecast</Button>
          </Inline>
        )}
        {(c.interventions ?? []).length > 0 && (
          <Stack space="space.100">
            <Heading as="h4">Recovery proposals</Heading>
            <Interventions items={c.interventions} onAction={onAction} />
          </Stack>
        )}
      </Stack>
    </Box>
  );
};

const App = () => {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = () => invoke('getPanel').then(setData).catch((e) => setError(String(e)));
  useEffect(() => { load(); }, []);

  // Runs a resolver, shows any error it returns, then reloads the panel.
  const onAction = async (name, payload) => {
    setBusy(true); setError(null);
    try {
      const r = await invoke(name, payload);
      if (r?.error) setError(r.error);
      await load();
    } catch (e) { setError(String(e)); }
    setBusy(false);
  };

  if (!data && !error) return <Spinner label="Loading commitments" />;
  return (
    <Stack space="space.200">
      {error && <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>}
      {busy && <Spinner size="small" label="Working" />}
      {data && data.commitments.length === 0 && (
        <Text>No commitments are tracked on this issue. Ask the Covenant agent to capture one from a comment.</Text>
      )}
      {data?.commitments.map((c) => <Commitment key={c.id} c={c} me={data.accountId} onAction={onAction} />)}
      {data?.decisions.length > 0 && (
        <Stack space="space.100">
          <Heading as="h4">Project decisions</Heading>
          {data.decisions.map((d) => d.restricted
            ? <Text key={d.id}>A decision from a source you cannot view.</Text>
            : (
              <Inline key={d.id} space="space.100" alignBlock="center" shouldWrap>
                <Lozenge appearance={d.confirmation === 'confirmed' ? 'success' : 'moved'}>{d.confirmation}</Lozenge>
                <Text>{d.statement || d.id}</Text>
                {d.confirmation !== 'confirmed' && (
                  <Button spacing="compact" onClick={() => onAction('confirmRecord', { id: d.id, type: 'decision' })}>Confirm</Button>
                )}
              </Inline>
            ))}
        </Stack>
      )}
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
