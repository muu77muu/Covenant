import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box, Button, ButtonGroup, Checkbox, DatePicker, Heading, Inline, Label, Lozenge, SectionMessage, Select, Spinner, Stack, Strong, Text,
  TextArea, Textfield, User, UserPicker,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { describeReason } from '../engine/risk.js';
import { describeChange, describeEvent } from '../engine/history.js';
import { statusOf } from '../engine/teams.js';
// Same status and urgency symbols as the board, so a promise looks the same everywhere.
import { CriticalityLozenge, StatusLozenge, UrgencyLozenge } from './board/parts.jsx';

// "Covenant" issue panel: shows the commitments and decisions that govern this issue, lets the owner
// update their forecast, lets the owner / a project admin confirm proposals, and lets someone with
// edit rights plan, approve and carry out a recovery for an at-risk promise.

// Plain-language reasons come from the risk engine itself (describeReason), so wording stays in one place.


// Plain words for stored values (they stay as they are in storage).
const plain = (v) => { const t = String(v ?? '').replace(/_/g, ' ').toLowerCase(); return t ? `${t.charAt(0).toUpperCase()}${t.slice(1)}` : ''; };
const COMPLIANCE = {
  ALLOWED: 'Allowed by the project decisions', NOT_APPLICABLE: 'No project decision applies',
  CONDITIONAL: 'Allowed only on conditions set by a project decision', UNKNOWN: 'Unclear: check it against the project decisions',
  CONFLICT: 'Goes against a project decision',
};
const IV_STATUS = { proposed: ['Waiting for approval', 'new'], approved: ['Approved', 'inprogress'], executing: ['Carrying out', 'inprogress'],
  done: ['Done', 'success'], rejected: ['Rejected', 'default'], expired: ['Needs approving again', 'moved'] };

const Interventions = ({ items, onAction }) => (
  <Stack space="space.100">
    {items.map((iv) => (
      <Box key={iv.id} padding="space.100" xcss={{ backgroundColor: 'color.background.neutral', borderRadius: 'border.radius' }}>
        <Stack space="space.050">
          <Inline space="space.100" alignBlock="center">
            <Strong>{plain(iv.change?.type) || 'Recovery'}</Strong>
            <Lozenge appearance={(IV_STATUS[iv.status] ?? [])[1] ?? 'default'}>{(IV_STATUS[iv.status] ?? [])[0] ?? plain(iv.status)}</Lozenge>
          </Inline>
          <Text>{COMPLIANCE[iv.evaluation?.compliance?.result] ?? plain(iv.evaluation?.compliance?.result ?? 'Not checked')}
            {iv.evaluation?.requiresRenegotiation ? '. It also needs a new date agreed with the waiting team.' : ''}</Text>
          {/* Carrying it out re-checks everything first (execution/execute.js): the approval is less than
              a day old, the work and the project decisions have not changed, and the plan still helps.
              Then it creates a tracked Jira task, links it, comments and records it on the promise. */}
          {['approved', 'executing'].includes(iv.status) && (
            <Stack space="space.050">
              <Text>{iv.status === 'executing'
                ? 'Partly carried out. Carry it out again to finish from the step that stopped.'
                : 'Approved. Carrying it out creates a tracked task for the change, links it to this issue and tells both teams.'}</Text>
              <Inline><Button appearance="primary" onClick={() => onAction('executeRecovery', { interventionId: iv.id })}>Carry it out</Button></Inline>
            </Stack>
          )}
          {iv.status === 'done' && (iv.stages ?? []).find((s) => s.name === 'createTask')?.out?.taskKey && (
            <Text>{`Follow-up task: ${iv.stages.find((s) => s.name === 'createTask').out.taskKey}`}</Text>
          )}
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
const CRITICALITY_OPTIONS = ['low', 'normal', 'high', 'critical'].map((v) => ({ label: `${v.charAt(0).toUpperCase()}${v.slice(1)}`, value: v }));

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
          <UrgencyLozenge u={u} />
          <Text>{(u.factors ?? []).join(' · ')}</Text>
        </Inline>
      ) : <Text>{c.confirmation !== 'confirmed' ? 'Scored once the commitment is confirmed.' : 'Not scored yet.'}</Text>}
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <Text>Criticality: <Strong>{c.criticality ?? 'normal'}</Strong></Text>
        <CriticalityLozenge level={c.criticality} />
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
          <StatusLozenge status={u.status} />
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
        : <Lozenge>No linked code activity yet</Lozenge>)}
      {(twg.errors ?? []).length > 0 && <Text>Some graph data could not be loaded: {twg.errors.join('; ')}</Text>}
    </Stack>
  );
};

// "No promise covers this link yet": shown on a task (for example one just created and linked)
// that blocks, or is blocked by, another team's task with no promise between them. Every field is
// filled in from the graph of tasks (actions/suggestions.js); the person checks the wording and the
// date, then records it in one click. It starts as awaiting confirmation by its owner.
const SuggestedPromise = ({ s, onAction }) => {
  const [statement, setStatement] = useState(s.statement);
  const [date, setDate] = useState(s.suggestedDate ?? '');
  const from = s.filledFrom ?? {};
  const source = (v) => (v ? ` (from ${v})` : '');
  return (
    <SectionMessage appearance="discovery" title={s.direction === 'blocks'
      ? `This task blocks ${s.waiting}: no promise covers it yet` : `${s.deliverable} blocks this task: no promise covers it yet`}>
      <Stack space="space.100">
        <Text>{`${s.providerTeam ?? s.ownerName ?? 'Unknown team'}${source(from.providerTeam)} → ${s.recipientTeam ?? 'unknown team'}${source(from.recipientTeam)}`}</Text>
        {s.ownerId && (
          <Inline space="space.050" alignBlock="center"><Text>Owner:</Text><User accountId={s.ownerId} /><Text size="small">{source(from.owner)}</Text></Inline>
        )}
        <TextArea value={statement} onChange={(e) => setStatement(e.target.value)} />
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <DatePicker value={date} onChange={setDate} />
          {from.date && <Text size="small">{`Suggested from ${from.date}`}</Text>}
        </Inline>
        <ButtonGroup>
          <Button appearance="primary" isDisabled={!statement.trim() || !date}
            onClick={() => onAction('recordSuggestion', { statement, committedDate: date, deliverableIssueKey: s.deliverable,
              dependentIssueKeys: [s.waiting], providerTeam: s.providerTeam ?? '', recipientTeam: s.recipientTeam ?? '', ownerId: s.ownerId })}>
            Record this promise
          </Button>
          <Button appearance="subtle" onClick={() => onAction('dismissIssueSuggestion', { id: s.id })}>Not a promise</Button>
        </ButtonGroup>
      </Stack>
    </SectionMessage>
  );
};

// Plan a recovery for an at-risk or breached promise: pick what to change, check it against the
// project's confirmed decisions and the dependency graph (actions/core.js evaluateOptionCore), then
// propose it. Someone with edit rights approves it, then carries it out (Interventions above).
const RECOVERY_TYPES = [
  { label: 'Move the delivery date', value: 'RESCHEDULE' },
  { label: 'Let the waiting work start early with mocks', value: 'DECOUPLE' },
  { label: 'Deliver less (reduce scope)', value: 'REDUCE_SCOPE' },
  { label: 'Ask for an approval that unblocks it', value: 'REQUEST_APPROVAL' },
  { label: 'Release to customers now', value: 'CUSTOMER_RELEASE' },
];
const AUDIENCE = [{ label: 'Internal integration only', value: 'internal' }, { label: 'Customers too', value: 'customers' }];
const REVIEW = [{ label: 'Security review approved', value: 'APPROVED' }, { label: 'Security review not approved yet', value: 'NOT_STARTED' }];

// Builds the option the decision rules check (engine/rules.js). Every field a rule may test is
// asked for: the product area (a rule's scope), the audience of mocks, the security review state.
function recoveryOption(c, f) {
  const base = { type: f.type.value, ...(f.component.trim() ? { component: f.component.trim().toLowerCase() } : {}),
    ...(f.note.trim() ? { note: f.note.trim() } : {}) };
  switch (f.type.value) {
    case 'RESCHEDULE': return { ...base, issueKey: c.deliverableIssueKey, newDate: f.date };
    case 'DECOUPLE': return { ...base, actionType: 'USE_MOCK_ENDPOINTS', fromKey: c.deliverableIssueKey, toKey: f.toKey?.value,
      audience: f.audience.value, affectedIssueKeys: f.toKey ? [f.toKey.value] : [] };
    case 'REQUEST_APPROVAL': return { ...base, approvals: f.note.trim() ? [f.note.trim().toLowerCase()] : [] };
    case 'CUSTOMER_RELEASE': return { ...base, timing: 'now', securityReviewStatus: f.review.value };
    default: return { ...base, issueKey: c.deliverableIssueKey };
  }
}

const RecoveryPlanner = ({ c, onAction }) => {
  const waitingKeys = (c.dependentIssueKeys ?? []).map((k) => ({ label: k, value: k }));
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ type: RECOVERY_TYPES[0], date: '', note: '', component: '', toKey: waitingKeys[0] ?? null,
    audience: AUDIENCE[0], review: REVIEW[1] });
  const [check, setCheck] = useState(null);   // { loading } | evaluateOption result | { error }
  const set = (k) => (v) => { setF({ ...f, [k]: v }); setCheck(null); };
  const t = f.type.value;
  const ready = (t !== 'RESCHEDULE' || Boolean(f.date)) && (t !== 'DECOUPLE' || Boolean(f.toKey));
  const optionJson = () => JSON.stringify(recoveryOption(c, f));
  const runCheck = async () => {
    setCheck({ loading: true });
    try {
      const r = await invoke('evaluateOption', { commitmentId: c.id, optionJson: optionJson() });
      setCheck(r?.error ? { error: r.error } : r);
    } catch (e) { setCheck({ error: String(e) }); }
  };
  if (!open) return <Inline><Button onClick={() => setOpen(true)}>Plan a recovery…</Button></Inline>;
  return (
    <Box padding="space.100" xcss={{ backgroundColor: 'color.background.neutral', borderRadius: 'border.radius' }}>
      <Stack space="space.100">
        <Heading as="h4">Plan a recovery</Heading>
        <Stack space="space.050"><Label labelFor={`rec-1-${c.id}`}>What to change</Label><Select inputId={`rec-1-${c.id}`} value={f.type} options={RECOVERY_TYPES} onChange={set('type')} /></Stack>
        {t === 'RESCHEDULE' && <DatePicker value={f.date} onChange={set('date')} />}
        {t === 'DECOUPLE' && (waitingKeys.length
          ? <Stack space="space.050"><Label labelFor={`rec-2-${c.id}`}>Waiting task to start early</Label><Select inputId={`rec-2-${c.id}`} value={f.toKey} options={waitingKeys} onChange={set('toKey')} /></Stack>
          : <Text>No waiting task is linked to this promise.</Text>)}
        {t === 'DECOUPLE' && <Stack space="space.050"><Label labelFor={`rec-3-${c.id}`}>Who uses the mocks</Label><Select inputId={`rec-3-${c.id}`} value={f.audience} options={AUDIENCE} onChange={set('audience')} /></Stack>}
        {t === 'CUSTOMER_RELEASE' && <Stack space="space.050"><Label labelFor={`rec-4-${c.id}`}>Security review</Label><Select inputId={`rec-4-${c.id}`} value={f.review} options={REVIEW} onChange={set('review')} /></Stack>}
        {['REDUCE_SCOPE', 'REQUEST_APPROVAL'].includes(t) && (
          <Textfield placeholder={t === 'REQUEST_APPROVAL' ? 'Who needs to approve (for example security)' : 'What is left out, in a few words'}
            value={f.note} onChange={(e) => set('note')(e.target.value)} />
        )}
        <Textfield placeholder="Product area, as your decisions name it (for example billing)" value={f.component}
          onChange={(e) => set('component')(e.target.value)} />
        {check?.loading && <Spinner size="small" label="Checking" />}
        {check?.error && <Text color="color.text.danger">{check.error}</Text>}
        {check && !check.loading && !check.error && (
          <SectionMessage appearance={check.feasible ? 'success' : 'warning'} title={check.feasible ? 'This plan can be proposed' : 'This plan cannot be proposed'}>
            <Stack space="space.050">
              <Text>{COMPLIANCE[check.compliance?.result] ?? plain(check.compliance?.result)}</Text>
              {check.impact?.simulated && <Text>{check.impact.improved ? 'It brings the waiting work back on time, or closer.' : 'It does not make the waiting work any less late.'}</Text>}
              {check.requiresRenegotiation && <Text>{`It moves the date ${c.recipientTeam ?? 'the waiting team'} was promised, so they must agree a new date too.`}</Text>}
            </Stack>
          </SectionMessage>
        )}
        <ButtonGroup>
          {check?.feasible
            ? <Button appearance="primary" onClick={() => onAction('submitProposal', { commitmentId: c.id, optionJson: optionJson() })}>Propose for approval</Button>
            : <Button appearance="primary" isDisabled={!ready || Boolean(check?.loading)} onClick={runCheck}>Check against decisions</Button>}
          <Button appearance="subtle" onClick={() => { setOpen(false); setCheck(null); }}>Cancel</Button>
        </ButtonGroup>
      </Stack>
    </Box>
  );
};

// Archive (project admins): hides the promise everywhere, keeps its history; restorable from the
// board's More → Archived promises. Asks first, with an optional reason.
const ArchivePromise = ({ c, onAction }) => {
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  if (!asking) return <Inline><Button appearance="subtle" iconBefore="archive" onClick={() => setAsking(true)}>Archive this promise…</Button></Inline>;
  return (
    <SectionMessage appearance="warning" title="Archive this promise?">
      <Stack space="space.100">
        <Text>It disappears from the map, the tables, this panel and Teamwork Graph, and is no longer scored or escalated. Its history is kept, and a project admin can restore it from the board (More → Archived promises).</Text>
        <Label labelFor={`archive-${c.id}`}>Why (optional)</Label>
        <TextArea id={`archive-${c.id}`} value={reason} onChange={(e) => setReason(e.target.value)} />
        <ButtonGroup>
          <Button appearance="warning" onClick={() => onAction('archiveCommitment', { id: c.id, reason })}>Archive promise</Button>
          <Button appearance="subtle" onClick={() => setAsking(false)}>Cancel</Button>
        </ButtonGroup>
      </Stack>
    </SectionMessage>
  );
};

// One promise. The panel is narrow, so it shows what needs reading or doing first (status,
// urgent warnings, the promise, why it is at risk, a waiting change, the owner's actions) and puts
// the rest (teams, urgency settings, Teamwork Graph, confidence, history) behind "Show details".
const Commitment = ({ c, me, onAction }) => {
  const [forecast, setForecast] = useState(c.forecastDate ?? '');
  const [open, setOpen] = useState(false);
  if (c.restricted) {
    return <SectionMessage appearance="warning"><Text>A commitment on this issue comes from a source you cannot view.</Text></SectionMessage>;
  }
  // Plans still needing someone (approve, or carry out) stay in view; finished ones go under details.
  const ACTIVE = ['proposed', 'approved', 'executing'];
  const waiting = (c.interventions ?? []).filter((iv) => ACTIVE.includes(iv.status));
  const others = (c.interventions ?? []).filter((iv) => !ACTIVE.includes(iv.status));
  const troubled = c.confirmation === 'confirmed' && c.lifecycle !== 'fulfilled' && ['at_risk', 'breached'].includes(statusOf(c));
  return (
    <Box padding="space.150" xcss={{ borderColor: 'color.border', borderWidth: 'border.width', borderStyle: 'solid', borderRadius: 'border.radius' }}>
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center" shouldWrap>
          {/* one status, as on the board: awaiting confirmation, on track, at risk, breached or delivered */}
          <StatusLozenge status={statusOf(c)} urgency={c.urgency} />
          {c.confirmation === 'confirmed' && <UrgencyLozenge u={c.urgency} />}
          {c.lifecycle && !['open', 'fulfilled', 'breached'].includes(c.lifecycle) && <Lozenge>{plain(c.lifecycle)}</Lozenge>}
        </Inline>
        {['high', 'critical'].includes(c.urgency?.level) && c.confirmation === 'confirmed' && (
          <SectionMessage appearance={c.urgency.level === 'critical' ? 'error' : 'information'}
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
        {c.renegotiationPending && <SectionMessage appearance="warning"><Text>An approved recovery changes the deliverable date: renegotiate with {c.recipientTeam} (Propose a new date below).</Text></SectionMessage>}
        <Change c={c} onAction={onAction} />

        {c.confirmation !== 'confirmed' && (
          <Inline>
            <Button appearance="primary" onClick={() => onAction('confirmRecord', { id: c.id, type: 'commitment' })}>Confirm commitment</Button>
          </Inline>
        )}
        {c.ownerId === me && (
          <Inline space="space.100" alignBlock="end">
            <DatePicker value={forecast} onChange={setForecast} />
            <Button isDisabled={!forecast} onClick={() => onAction('setForecast', { id: c.id, date: forecast })}>Update my forecast</Button>
          </Inline>
        )}
        {waiting.length > 0 && (
          <Stack space="space.100">
            <Heading as="h4">Recovery plan</Heading>
            <Interventions items={waiting} onAction={onAction} />
          </Stack>
        )}
        {troubled && !waiting.length && <RecoveryPlanner c={c} onAction={onAction} />}

        <Inline>
          <Button spacing="compact" appearance="subtle" iconAfter={open ? 'chevron-up' : 'chevron-down'} isSelected={open}
            onClick={() => setOpen(!open)}>
            {open ? 'Hide details' : 'Show details: teams, urgency, confidence, history'}
          </Button>
        </Inline>
        {open && (
          <Stack space="space.200">
            {(c.signals ?? []).length > 0 && <Text>Also: {c.signals.map(describeReason).join(' · ')}</Text>}
            {(c.impact ?? []).filter((i) => i.days).map((i) => (
              <Text key={i.issueKey}>{i.issueKey}: {i.days} day(s) late ({i.kind})</Text>
            ))}
            <Teams c={c} onAction={onAction} />
            <Urgency c={c} onAction={onAction} />
            <TeamworkGraph twg={c.teamworkGraph} />
            <Confidence c={c} me={me} onAction={onAction} />
            <History c={c} />
            {others.length > 0 && (
              <Stack space="space.100">
                <Heading as="h5">Earlier recovery plans</Heading>
                <Interventions items={others} onAction={onAction} />
              </Stack>
            )}
            {c.canArchive && <ArchivePromise c={c} onAction={onAction} />}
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

  const [suggested, setSuggested] = useState([]);   // Blocks links of this issue no promise covers
  const loadSuggested = () => invoke('getIssueSuggestions').then((r) => setSuggested(r?.suggestions ?? [])).catch(() => setSuggested([]));
  const load = () => invoke('getPanel').then(setData).catch((e) => setError(String(e)));
  useEffect(() => { load(); loadSuggested(); }, []);

  // Runs a resolver, shows any error it returns, then reloads the panel.
  const onAction = async (name, payload) => {
    setBusy(true); setError(null);
    try {
      const r = await invoke(name, payload);
      if (r?.error) setError(r.error);
      await load();
      if (['recordSuggestion', 'dismissIssueSuggestion'].includes(name)) await loadSuggested();
    } catch (e) { setError(String(e)); }
    setBusy(false);
  };

  if (!data && !error) return <Spinner label="Loading commitments" />;
  return (
    <Stack space="space.200">
      {/* A fixed summary row; progress appears in it, so the content below does not jump. */}
      {data && (
        <Inline space="space.100" alignBlock="center">
          <Text size="small">{data.commitments.length
            ? `${data.commitments.length} promise(s) on this issue` : 'No promises between teams on this issue yet'}</Text>
          {busy && <Spinner size="small" label="Working" />}
        </Inline>
      )}
      {error && <SectionMessage appearance="error" title="That did not work"><Text>{error}</Text></SectionMessage>}
      {suggested.map((sg) => <SuggestedPromise key={sg.id} s={sg} onAction={onAction} />)}
      {data && data.commitments.length === 0 && suggested.length === 0 && (
        <Text>{"Add one with New commitment on the project's Covenant page. Covenant then warns both teams before it slips."}</Text>
      )}
      {data?.commitments.map((c) => <Commitment key={c.id} c={c} me={data.accountId} onAction={onAction} />)}
      {data?.decisions.length > 0 && (
        <Stack space="space.100">
          <Heading as="h4">Project decisions</Heading>
          {data.decisions.map((d) => d.restricted
            ? <Text key={d.id}>A decision from a source you cannot view.</Text>
            : (
              <Inline key={d.id} space="space.100" alignBlock="center" shouldWrap>
                <Lozenge appearance={d.confirmation === 'confirmed' ? 'success' : 'new'}>{d.confirmation === 'confirmed' ? 'Confirmed' : 'Awaiting confirmation'}</Lozenge>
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
