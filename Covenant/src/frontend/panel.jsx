import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box, Button, ButtonGroup, Checkbox, DatePicker, Heading, Inline, Lozenge, SectionMessage, Select, Spinner, Stack, Strong, Text,
  TextArea, Textfield, User, UserPicker,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { describeReason } from '../engine/risk.js';
import { describeChange, describeEvent } from '../engine/history.js';

// "Covenant" issue panel: shows the commitments and decisions that govern this issue, lets the owner
// update their forecast, lets the owner / a project admin confirm proposals, and lets someone with
// edit rights approve a recovery proposal (which yields the execution id for the Rovo agent).

const RISK = {
  at_risk:  { label: 'At risk',  appearance: 'removed' },
  on_track: { label: 'On track', appearance: 'success' },
};

// Plain-language reasons come from the risk engine itself (describeReason), so wording stays in one place.

const RiskLozenge = ({ risk }) => {
  const r = RISK[risk] ?? RISK.on_track;   // not scored yet / no forecast: nothing says it is late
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

// The owner's confidence that the promise makes its date. Low makes it at risk straight away.
const CONFIDENCE_OPTIONS = [
  { value: 'high', label: 'High: it will make the date' },
  { value: 'medium', label: 'Medium: probably, but something could slip' },
  { value: 'low', label: 'Low: unlikely to make the date' },
];
const Confidence = ({ c, me, onAction }) => {
  const [level, setLevel] = useState(c.confidence ?? null);
  const [note, setNote] = useState('');
  const owner = c.ownerId === me && c.confirmation === 'confirmed' && c.lifecycle !== 'fulfilled';
  if (!owner && !c.confidence) return null;
  return (
    <Stack space="space.050">
      <Heading as="h5">Confidence</Heading>
      <Text>{c.confidence
        ? `Owner: ${c.confidence}${c.confidenceNote ? ` (${c.confidenceNote})` : ''}, set ${String(c.confidenceUpdatedAt).slice(0, 10)}.`
        : 'You have not said how confident you are yet. It counts for a week.'}</Text>
      {owner && (
        <Inline space="space.100" alignBlock="end" shouldWrap>
          <Select spacing="compact" options={CONFIDENCE_OPTIONS} placeholder="How confident are you?"
            value={CONFIDENCE_OPTIONS.find((o) => o.value === level) ?? null} onChange={(o) => setLevel(o?.value ?? null)} />
          <Textfield isCompact width={220} placeholder="What it depends on (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
          <Button spacing="compact" isDisabled={!level} onClick={() => onAction('setConfidence', { id: c.id, level, note })}>Save confidence</Button>
        </Inline>
      )}
    </Stack>
  );
};

// Renegotiation: propose a new date or wording with a reason; the other side accepts or rejects.
const Change = ({ c, onAction }) => {
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState('');
  const [wording, setWording] = useState('');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [review, setReview] = useState(null);    // knock-on plan while reviewing an accept
  const [withKnockOn, setWithKnockOn] = useState(true);
  const p = c.pendingChange;
  // "Review and accept": the knock-on changes of the new date (src/actions/changeSet.js), so they
  // can be confirmed together, with one summary comment instead of one per promise.
  const startReview = async () => {
    setReview({ loading: true });
    try {
      const r = await invoke('previewChange', { id: c.id });
      setReview(r?.error ? { error: r.error } : { plan: r.plan });
    } catch (e) { setReview({ error: String(e) }); }
  };
  if (p && review) {
    const plan = review.plan;
    const n = (plan?.promises ?? []).filter((x) => x.mode !== 'skip').length + (plan?.tasks ?? []).length;
    return (
      <SectionMessage appearance="warning" title="Review changes before accepting">
        <Stack space="space.100">
          {review.loading && <Spinner size="small" label="Working out the knock-on changes" />}
          {review.error && <Text>{review.error}</Text>}
          {plan && <Text>{`${plan.root.deliverableIssueKey} moves ${plan.root.oldDate} → ${plan.root.newDate}.`}</Text>}
          {plan && plan.promises.length === 0 && <Text>Nothing waiting on it has to move.</Text>}
          {(plan?.promises ?? []).map((x) => (
            <Text key={x.id}>{`• ${x.deliverableIssueKey} (${x.provider} → ${x.recipient}) ${x.oldDate} → ${x.newDate}: `
              + (x.mode === 'apply' ? 'moves now' : x.mode === 'propose' ? 'proposed to its other side' : `not changed, ${x.note}`)}</Text>
          ))}
          {(plan?.tasks ?? []).map((x) => <Text key={x.key}>{`• Jira due date of ${x.key}: ${x.oldDue} → ${x.newDue}`}</Text>)}
          {(plan?.releases ?? []).length > 0 && <Text>{`Releases that ship late: ${plan.releases.map((r) => r.name).join(', ')}`}</Text>}
          {n > 0 && <Checkbox isChecked={withKnockOn} onChange={() => setWithKnockOn(!withKnockOn)}
            label={`Also make these ${n} knock-on change(s), and tell everyone in one comment`} />}
          {!review.loading && (
            <ButtonGroup>
              <Button spacing="compact" appearance="primary" isDisabled={Boolean(review.error)}
                onClick={() => (withKnockOn && n > 0
                  ? onAction('applyChangeSet', { id: c.id, note })
                  : onAction('decideChange', { id: c.id, accept: true, note }))}>
                {withKnockOn && n > 0 ? `Confirm ${n + 1} changes` : 'Accept this change only'}
              </Button>
              <Button spacing="compact" appearance="subtle" onClick={() => setReview(null)}>Back</Button>
            </ButtonGroup>
          )}
        </Stack>
      </SectionMessage>
    );
  }
  if (p) {
    return (
      <SectionMessage appearance="information" title="A change to this promise is waiting for an answer">
        <Stack space="space.100">
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Text>Proposed by</Text><User accountId={p.proposedBy} /><Text>{`on ${p.proposedAt.slice(0, 10)}: ${describeChange(p)}`}</Text>
          </Inline>
          {p.newStatement && <Text>{`New wording: "${p.newStatement}"`}</Text>}
          {c.canDecide ? (
            <Inline space="space.100" alignBlock="end" shouldWrap>
              <Textfield isCompact width={240} placeholder="Note to the proposer (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
              {p.newDate
                ? <Button spacing="compact" appearance="primary" onClick={startReview}>Review and accept…</Button>
                : <Button spacing="compact" appearance="primary" onClick={() => onAction('decideChange', { id: c.id, accept: true, note })}>Accept</Button>}
              <Button spacing="compact" onClick={() => onAction('decideChange', { id: c.id, accept: false, note })}>Reject</Button>
            </Inline>
          ) : <Text>The other side of the promise, or a project admin, decides. Until then it keeps its current date.</Text>}
        </Stack>
      </SectionMessage>
    );
  }
  if (!c.canPropose) return null;
  if (!open) return <Button spacing="compact" onClick={() => setOpen(true)}>Propose a new date or scope</Button>;
  return (
    <Stack space="space.100">
      <Heading as="h5">Propose a change</Heading>
      <Text>The other side has to accept it; the promise keeps its current date until then.</Text>
      <DatePicker value={date} onChange={setDate} />
      <TextArea placeholder="New wording (optional, for a change of scope)" value={wording} onChange={(e) => setWording(e.target.value)} />
      <TextArea placeholder="Why it has to change (required)" value={reason} onChange={(e) => setReason(e.target.value)} />
      <ButtonGroup>
        <Button appearance="primary" isDisabled={!reason.trim() || (!date && !wording.trim())}
          onClick={() => onAction('proposeChange', { id: c.id, newDate: date || null, newStatement: wording, reason })}>Propose change</Button>
        <Button appearance="subtle" onClick={() => setOpen(false)}>Cancel</Button>
      </ButtonGroup>
    </Stack>
  );
};

// What happened to the promise, newest first (the last 8 entries).
const History = ({ c }) => {
  const list = [...(c.history ?? [])].reverse().slice(0, 8);
  if (!list.length) return null;
  return (
    <Stack space="space.050">
      <Heading as="h5">{c.slips > 0 ? `History (date moved ${c.slips}×)` : 'History'}</Heading>
      {list.map((h, i) => (
        <Inline key={`${h.at}-${i}`} space="space.100" alignBlock="center" shouldWrap>
          <Text size="small">{String(h.at).slice(0, 10)}</Text>
          <Text size="small">{describeEvent(h)}</Text>
          {h.by && <User accountId={h.by} />}
        </Inline>
      ))}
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
        {(c.signals ?? []).length > 0 && <Text>Also: {c.signals.map(describeReason).join(' · ')}</Text>}
        {(c.impact ?? []).filter((i) => i.days).map((i) => (
          <Text key={i.issueKey}>{i.issueKey}: {i.days} day(s) late ({i.kind})</Text>
        ))}
        <Teams c={c} onAction={onAction} />
        <Urgency c={c} onAction={onAction} />
        <TeamworkGraph twg={c.teamworkGraph} />
        {c.renegotiationPending && <SectionMessage appearance="warning"><Text>An approved recovery changes the deliverable date: renegotiate with {c.recipientTeam} (Propose a new date below).</Text></SectionMessage>}
        <Change c={c} onAction={onAction} />
        <Confidence c={c} me={me} onAction={onAction} />

        {c.confirmation !== 'confirmed' && (
          <Button appearance="primary" onClick={() => onAction('confirmRecord', { id: c.id, type: 'commitment' })}>Confirm commitment</Button>
        )}
        {c.ownerId === me && (
          <Inline space="space.100" alignBlock="end">
            <DatePicker value={forecast} onChange={setForecast} />
            <Button isDisabled={!forecast} onClick={() => onAction('setForecast', { id: c.id, date: forecast })}>Update my forecast</Button>
          </Inline>
        )}
        <History c={c} />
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
