import React, { useMemo, useState } from 'react';
import {
  Button, Checkbox, DatePicker, DynamicTable, Inline, Label, Lozenge, Modal, ModalBody, ModalFooter, ModalHeader, ModalTitle,
  ModalTransition, RadioGroup, SectionMessage, Select, Spinner, Stack, Tab, TabList, TabPanel, Tabs, Text, TextArea, User,
} from '@forge/react';
import { slipImpact } from '../../engine/impact.js';
import { planCascade } from '../../engine/cascade.js';
import { describeChange, describeEvent } from '../../engine/history.js';
import { describeReason } from '../../engine/risk.js';
import { statusOf, teamsOf } from '../../engine/teams.js';
import { CriticalityLozenge, StatusLozenge, issueLink } from './parts.jsx';

// "Details" window for one commitment on the board, in four tabs:
//   What if it slips - which other promises and Jira releases move if this one is N days late
//                      (engine/impact.js, computed here in the browser)
//   Change           - renegotiate: propose a new date or wording with a reason; the other side
//                      accepts or rejects it (src/actions/changes.js)
//   Confidence       - the owner says how sure they are it makes the date (low = at risk now)
//   History          - everything that happened to the promise, newest first
//   Review changes   - opens when the person accepts a new date: every knock-on change (promises
//                      that wait on this one, their Jira due dates, late releases, who is told),
//                      each with a tick box, then ONE confirmation applies them all and posts ONE
//                      summary comment (src/actions/changeSet.js, engine/cascade.js)
// Actions go through onAction(name, payload, describeResult), which closes the window, runs the
// resolver and shows the result at the top of the board.

const SLIP_OPTIONS = [1, 2, 3, 5, 7, 10, 14].map((n) => ({ value: n, label: `${n} day${n === 1 ? '' : 's'} late` }));
const CONFIDENCE = [
  { name: 'confidence', value: 'high', label: 'High: it will make the date' },
  { name: 'confidence', value: 'medium', label: 'Medium: probably, but something could slip' },
  { name: 'confidence', value: 'low', label: 'Low: it is unlikely to make the date (shows as at risk)' },
];

// Tabs by name: the Review changes tab only exists while a change set is being reviewed.
const BASE_TABS = ['slip', 'change', 'confidence', 'history'];
const HOW = {
  apply: { appearance: 'success', label: 'Moves now' },
  propose: { appearance: 'new', label: 'Proposed to its other side' },
  skip: { appearance: 'default', label: 'Not changed' },
};
const promiseHead = { cells: ['', 'Promise', 'Teams', 'Date', 'How', 'Because of'].map((c, i) => ({ key: `h${i}`, content: c })) };
const taskHead = { cells: ['', 'Jira issue', 'Due date'].map((c, i) => ({ key: `t${i}`, content: c })) };

const impactHead = { cells: ['Promise', 'Teams', 'Due', 'Would land', 'Late by', 'Because of'].map((c) => ({ key: c, content: c })) };

export const Details = ({ c, all, onClose, onAction, onPreview, initialTab = 0 }) => {
  const [tab, setTab] = useState(BASE_TABS[initialTab] ?? 'slip');
  const [review, setReview] = useState(null);         // { loading } | { plan, canApply } | { error }
  const [include, setInclude] = useState(new Set());  // knock-on promise ids ticked
  const [taskKeys, setTaskKeys] = useState(new Set()); // Jira issues whose due date moves
  const [days, setDays] = useState(3);
  const [newDate, setNewDate] = useState('');
  const [newStatement, setNewStatement] = useState('');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [confidence, setConfidence] = useState(c.confidence ?? 'high');
  const [confidenceNote, setConfidenceNote] = useState('');
  const [archiving, setArchiving] = useState(false);   // asking "archive this promise?" (admins only)
  const [archiveReason, setArchiveReason] = useState('');
  const impact = useMemo(() => slipImpact(all, c.id, days), [all, c.id, days]);
  const t = teamsOf(c);
  const open = c.lifecycle !== 'fulfilled';
  const pending = c.pendingChange;
  const tabs = review ? ['slip', 'change', 'review', 'confidence', 'history'] : BASE_TABS;
  // While proposing a date: the promises waiting on this one that the new date would push back
  // (computed here from the board's data; the exact plan is made again when it is accepted).
  const proposalKnockOn = useMemo(() => (newDate && newDate > (c.committedDate ?? '') ? planCascade(all, c.id, newDate) : null),
    [all, c.id, c.committedDate, newDate]);

  // "Review and accept": asks the server for the full plan, ticks everything that can change.
  const startReview = async () => {
    setReview({ loading: true });
    setTab('review');
    try {
      const r = await onPreview({ id: c.id });
      if (r?.error) { setReview({ error: r.error }); return; }
      const plan = r.plan;
      setInclude(new Set((plan?.promises ?? []).filter((p) => p.mode !== 'skip').map((p) => p.id)));
      setTaskKeys(new Set((plan?.tasks ?? []).map((x) => x.key)));
      setReview({ plan, canApply: r.canApply, note: r.note });
    } catch (e) { setReview({ error: String(e) }); }
  };
  const toggle = (set, setter, id) => { const n = new Set(set); if (n.has(id)) n.delete(id); else n.add(id); setter(n); };
  const plan = review?.plan;
  const nChanges = 1 + include.size + taskKeys.size;

  const impactRows = (impact?.affected ?? []).map((a) => ({ key: a.id, cells: [
    { key: 's', content: (
      <Stack space="space.0">
        <Inline space="space.050" alignBlock="center">{issueLink(a.deliverableIssueKey)}
          <CriticalityLozenge level={a.criticality} /></Inline>
        <Text size="small">{a.statement}</Text>
      </Stack>) },
    { key: 't', content: `${a.provider} → ${a.recipient}` },
    { key: 'd', content: a.committedDate },
    { key: 'n', content: a.newDate },
    { key: 'l', content: a.lateBy ? <Text color="color.text.danger">{`${a.lateBy} d${a.newlyLate ? ' (newly late)' : ''}`}</Text> : 'on time' },
    { key: 'v', content: a.via ?? '' },
  ] }));

  return (
    <ModalTransition>
      <Modal onClose={onClose} width="x-large" label={`Commitment ${c.deliverableIssueKey}`}>
        <ModalHeader>
          <ModalTitle>{`${c.deliverableIssueKey}: ${t.provider.name} → ${t.recipient.name}`}</ModalTitle>
        </ModalHeader>
        <ModalBody>
          {archiving && (
            <SectionMessage appearance="warning" title="Archive this promise?">
              <Stack space="space.100">
                <Text>{`${t.provider.name} will no longer owe ${t.recipient.name} "${c.statement}". It disappears from the map, `
                  + 'the tables, the issue panel and Teamwork Graph, and is no longer scored or escalated. Promises that waited on it are re-scored. '
                  + 'Its history is kept, and a project admin can restore it from More → Archived promises. To change the date or wording instead, use Change.'}</Text>
                <Label labelFor="archive-reason">Why (optional, kept in its history)</Label>
                <TextArea id="archive-reason" value={archiveReason} onChange={(e) => setArchiveReason(e.target.value)} />
              </Stack>
            </SectionMessage>
          )}
          <Stack space="space.200">
            <Stack space="space.050">
              <Inline space="space.100" alignBlock="center" shouldWrap>
                <StatusLozenge status={statusOf(c)} urgency={c.urgency} />
                {pending && <Lozenge appearance="new">Change proposed</Lozenge>}
                {c.slips > 0 && <Lozenge>{`Date moved ${c.slips}×`}</Lozenge>}
                <Text>{`Due ${c.committedDate}${c.forecastOn && c.forecastOn !== c.committedDate ? ` · expected ${c.forecastOn}` : ''}`}</Text>
              </Inline>
              <Text>{c.statement}</Text>
            </Stack>

            <Tabs id={`details-${c.id}`} selected={Math.max(0, tabs.indexOf(tab))} onChange={(i) => setTab(tabs[i])}>
              <TabList>
                <Tab>What if it slips</Tab>
                <Tab>{pending ? 'Change (waiting)' : 'Change'}</Tab>
                {review && <Tab>Review changes</Tab>}
                <Tab>Confidence</Tab>
                <Tab>{`History (${(c.history ?? []).length})`}</Tab>
              </TabList>

              {/* ---------- what if it slips ---------- */}
              <TabPanel>
                <Stack space="space.150">
                  {!impact ? <Text>Only open promises with a committed date can be simulated.</Text> : (
                    <Stack space="space.150">
                      <Inline space="space.100" alignBlock="center" shouldWrap>
                        <Text>If this lands</Text>
                        <Select spacing="compact" options={SLIP_OPTIONS} value={SLIP_OPTIONS.find((o) => o.value === days)}
                          onChange={(o) => setDays(o?.value ?? 3)} />
                        <Text>{`than expected (${impact.root.expected} → ${impact.root.newDate}):`}</Text>
                      </Inline>
                      <SectionMessage appearance={impact.highStakes || impact.releases.length ? 'warning' : impact.affected.length ? 'information' : 'success'}>
                        <Text>{impact.affected.length === 0
                          ? 'Nothing else moves: the promises waiting on this one have enough slack, or none is recorded.'
                          : `${impact.affected.length} other promise(s) move, ${impact.affected.filter((a) => a.lateBy > 0).length} of them past their date`
                            + `${impact.highStakes ? `, including ${impact.highStakes} high or critical` : ''}.`
                            + `${impact.releases.length ? ` Jira release(s) that would ship late: ${impact.releases.map((r) => `${r.name} (due ${r.releaseDate}, ${r.lateBy} d late)`).join(', ')}.` : ''}`}</Text>
                      </SectionMessage>
                      {impact.affected.length > 0 && <DynamicTable head={impactHead} rows={impactRows} rowsPerPage={10} label="Promises that move" />}
                      <Text size="small">How it is worked out: each waiting promise still needs its own remaining work (the Jira estimate, or 1 day) after this one lands, and moves only when that takes it past the date it is expected on now.</Text>
                    </Stack>
                  )}
                </Stack>
              </TabPanel>

              {/* ---------- change (renegotiation) ---------- */}
              <TabPanel>
                <Stack space="space.150">
                  {pending && (
                    <SectionMessage appearance="information" title="A change is waiting for an answer">
                      <Stack space="space.100">
                        <Inline space="space.100" alignBlock="center" shouldWrap>
                          <Text>Proposed by</Text><User accountId={pending.proposedBy} />
                          <Text>{`on ${pending.proposedAt.slice(0, 10)}`}</Text>
                        </Inline>
                        <Text>{describeChange(pending)}</Text>
                        {pending.newStatement && <Text>{`New wording: "${pending.newStatement}"`}</Text>}
                        {c.canDecide ? (
                          <Stack space="space.100">
                            <Label labelFor="decide-note">Note to the proposer (optional)</Label>
                            <TextArea id="decide-note" value={note} onChange={(e) => setNote(e.target.value)} />
                            <Inline space="space.100">
                              {pending.newDate
                                ? <Button appearance="primary" onClick={startReview}>Review and accept…</Button>
                                : <Button appearance="primary" onClick={() => onAction('decideChange', { id: c.id, accept: true, note },
                                  (r) => r.message)}>Accept change</Button>}
                              <Button onClick={() => onAction('decideChange', { id: c.id, accept: false, note }, (r) => r.message)}>Reject</Button>
                            </Inline>
                          </Stack>
                        ) : <Text>The other side of the promise, or a project admin, accepts or rejects it. Until then the promise keeps its current date.</Text>}
                      </Stack>
                    </SectionMessage>
                  )}
                  {!pending && c.canPropose && (
                    <Stack space="space.150">
                      <Text>Ask the other side to agree a new date or new wording. The promise keeps its current date until they accept, so a slip is never hidden.</Text>
                      <Stack space="space.050">
                        <Label labelFor="chg-date">New committed date</Label>
                        <DatePicker id="chg-date" value={newDate} onChange={setNewDate} />
                      </Stack>
                      <Stack space="space.050">
                        <Label labelFor="chg-text">New wording (optional, for a change of scope)</Label>
                        <TextArea id="chg-text" value={newStatement} placeholder={c.statement} onChange={(e) => setNewStatement(e.target.value)} />
                      </Stack>
                      <Stack space="space.050">
                        <Label labelFor="chg-reason">Why it has to change *</Label>
                        <TextArea id="chg-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
                      </Stack>
                      {proposalKnockOn && (proposalKnockOn.promises.length > 0
                        ? (
                          <SectionMessage appearance="warning" title={`If accepted, ${proposalKnockOn.promises.length} promise(s) waiting on this one also move`}>
                            <Text>{proposalKnockOn.promises.map((p) => `${p.deliverableIssueKey} (${p.provider} → ${p.recipient}) ${p.oldDate} → ${p.newDate}`).join(' · ')}</Text>
                            <Text size="small">Whoever accepts reviews these knock-on changes and confirms them together, and everyone involved is told in one comment.</Text>
                          </SectionMessage>
                        )
                        : <Text size="small">Nothing waiting on this promise has to move for that date.</Text>)}
                    </Stack>
                  )}
                  {!pending && !c.canPropose && (
                    <Text>{open ? 'Only the owner, the person who recorded the promise, or a project admin can propose a change.' : 'This promise is delivered.'}</Text>
                  )}
                </Stack>
              </TabPanel>

              {/* ---------- review changes (only while a change set is reviewed) ---------- */}
              {review && (
                <TabPanel>
                  <Stack space="space.150">
                    {review.loading && <Spinner label="Working out the knock-on changes" />}
                    {review.error && <SectionMessage appearance="error"><Text>{review.error}</Text></SectionMessage>}
                    {!review.loading && !review.error && !plan && <Text>{review.note ?? 'Nothing else moves.'}</Text>}
                    {plan && (
                      <Stack space="space.150">
                        <SectionMessage appearance={plan.promises.length || plan.releases.length ? 'warning' : 'success'}
                          title={`${plan.root.deliverableIssueKey} moves ${plan.root.oldDate} → ${plan.root.newDate} (${plan.root.movesBy} d)`}>
                          <Text>{plan.promises.length === 0
                            ? 'Nothing waiting on it has to move: the promises after it have enough slack.'
                            : `${plan.promises.length} promise(s) wait on it and no longer fit: ${plan.counts.apply} can move now, `
                              + `${plan.counts.propose} will be proposed to their other side${plan.counts.skip ? `, ${plan.counts.skip} already have a change waiting` : ''}.`}</Text>
                          {plan.tasks.length > 0 && <Text>{`${plan.tasks.length} Jira due date(s) would fall before the new plan and can move with it.`}</Text>}
                          {plan.releases.length > 0 && <Text>{`Releases that would ship late: ${plan.releases.map((r) => `${r.name} (due ${r.releaseDate}, ${r.lateBy} d late)`).join(', ')}.`}</Text>}
                          <Text size="small">{`One summary comment tells the ${plan.notify.length} other people involved, instead of a comment per promise.`}</Text>
                        </SectionMessage>
                        {plan.promises.length > 0 && (
                          <DynamicTable head={promiseHead} label="Knock-on promises" rowsPerPage={10} rows={plan.promises.map((p) => ({ key: p.id, cells: [
                            { key: 'x', content: p.mode === 'skip' ? '' : (
                              <Checkbox isChecked={include.has(p.id)} label="Include" onChange={() => toggle(include, setInclude, p.id)} />) },
                            { key: 's', content: (
                              <Stack space="space.0">
                                <Inline space="space.050" alignBlock="center">{issueLink(p.deliverableIssueKey)}
                                  <CriticalityLozenge level={p.criticality} /></Inline>
                                <Text size="small">{p.statement}</Text>
                              </Stack>) },
                            { key: 't', content: `${p.provider} → ${p.recipient}` },
                            { key: 'd', content: `${p.oldDate} → ${p.newDate} (+${p.movesBy} d)` },
                            { key: 'h', content: (
                              <Stack space="space.0">
                                <Lozenge appearance={HOW[p.mode].appearance}>{HOW[p.mode].label}</Lozenge>
                                {p.note && <Text size="small">{p.note}</Text>}
                              </Stack>) },
                            { key: 'v', content: p.via ?? '' },
                          ] }))} />
                        )}
                        {plan.tasks.length > 0 && (
                          <DynamicTable head={taskHead} label="Jira due dates" rows={plan.tasks.map((x) => ({ key: x.key, cells: [
                            { key: 'x', content: <Checkbox isChecked={taskKeys.has(x.key)} label="Move" onChange={() => toggle(taskKeys, setTaskKeys, x.key)} /> },
                            { key: 'k', content: issueLink(x.key) },
                            { key: 'd', content: `${x.oldDue} → ${x.newDue}` },
                          ] }))} />
                        )}
                        <Text size="small">Unticked promises keep their date; they are re-scored, and will show as at risk if they no longer fit. Due dates move as you, so Jira only changes the ones you may edit.</Text>
                      </Stack>
                    )}
                  </Stack>
                </TabPanel>
              )}
              {/* ---------- confidence ---------- */}
              <TabPanel>
                <Stack space="space.150">
                  <Text>{c.confidence
                    ? `Owner's confidence: ${c.confidence}${c.confidenceNote ? ` (${c.confidenceNote})` : ''}, set ${String(c.confidenceUpdatedAt).slice(0, 10)}. It counts for a week.`
                    : 'The owner has not said how confident they are yet.'}</Text>
                  {(c.signals ?? []).length > 0 && <Text>{`Signals: ${c.signals.map(describeReason).join(' · ')}`}</Text>}
                  {c.isOwner && open && c.confirmation === 'confirmed' ? (
                    <Stack space="space.100">
                      <RadioGroup name="confidence" options={CONFIDENCE} value={confidence} onChange={(e) => setConfidence(e.target.value)} />
                      <Label labelFor="conf-note">What it depends on (optional)</Label>
                      <TextArea id="conf-note" value={confidenceNote} onChange={(e) => setConfidenceNote(e.target.value)} />
                    </Stack>
                  ) : <Text size="small">Only the owner sets this, once the promise is confirmed.</Text>}
                </Stack>
              </TabPanel>

              {/* ---------- history ---------- */}
              <TabPanel>
                <Stack space="space.100">
                  {(c.history ?? []).length === 0 && <Text>Nothing recorded yet.</Text>}
                  {[...(c.history ?? [])].reverse().map((h, i) => (
                    <Inline key={`${h.at}-${i}`} space="space.100" alignBlock="center" shouldWrap>
                      <Text size="small" color="color.text.subtlest">{String(h.at).slice(0, 10)}</Text>
                      <Text>{describeEvent(h)}</Text>
                      {h.by && <User accountId={h.by} />}
                    </Inline>
                  ))}
                </Stack>
              </TabPanel>
            </Tabs>
          </Stack>
        </ModalBody>
        <ModalFooter>
          {archiving ? (<>
            <Button appearance="warning" onClick={() => onAction('archiveCommitment', { id: c.id, reason: archiveReason }, (r) => r.message)}>Archive promise</Button>
            <Button appearance="subtle" onClick={() => setArchiving(false)}>Cancel</Button>
          </>) : (<>
          {c.canArchive && <Button appearance="subtle" iconBefore="archive" onClick={() => setArchiving(true)}>Archive…</Button>}
          {tab === 'review' && review && !review.loading && !review.error && (
            <Button appearance="primary" onClick={() => onAction('applyChangeSet',
              { id: c.id, include: [...include], tasks: [...taskKeys], note }, (r) => r.message)}>
              {`Confirm ${nChanges} change${nChanges === 1 ? '' : 's'}`}
            </Button>
          )}
          {tab === 'review' && <Button appearance="subtle" onClick={() => { setReview(null); setTab('change'); }}>Back</Button>}
          {tab === 'change' && !pending && c.canPropose && (
            <Button appearance="primary" isDisabled={!reason.trim() || (!newDate && !newStatement.trim())}
              onClick={() => onAction('proposeChange', { id: c.id, newDate: newDate || null, newStatement, reason }, (r) => r.message)}>
              Propose change
            </Button>
          )}
          {tab === 'confidence' && c.isOwner && open && c.confirmation === 'confirmed' && (
            <Button appearance="primary" onClick={() => onAction('setConfidence', { id: c.id, level: confidence, note: confidenceNote },
              (r) => r.message)}>Save confidence</Button>
          )}
          <Button appearance="subtle" onClick={onClose}>Close</Button>
          </>)}
        </ModalFooter>
      </Modal>
    </ModalTransition>
  );
};

