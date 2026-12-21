import React, { useMemo, useState } from 'react';
import {
  Button, DatePicker, DynamicTable, Inline, Label, Lozenge, Modal, ModalBody, ModalFooter, ModalHeader, ModalTitle,
  ModalTransition, RadioGroup, SectionMessage, Select, Stack, Tab, TabList, TabPanel, Tabs, Text, TextArea, User,
} from '@forge/react';
import { slipImpact } from '../../engine/impact.js';
import { describeChange, describeEvent } from '../../engine/history.js';
import { describeReason } from '../../engine/risk.js';
import { statusOf, teamsOf } from '../../engine/teams.js';
import { StatusLozenge, issueLink } from './parts.jsx';

// "Details" window for one commitment on the board, in four tabs:
//   What if it slips - which other promises and Jira releases move if this one is N days late
//                      (engine/impact.js, computed here in the browser)
//   Change           - renegotiate: propose a new date or wording with a reason; the other side
//                      accepts or rejects it (src/actions/changes.js)
//   Confidence       - the owner says how sure they are it makes the date (low = at risk now)
//   History          - everything that happened to the promise, newest first
// Actions go through onAction(name, payload, describeResult), which closes the window, runs the
// resolver and shows the result at the top of the board.

const SLIP_OPTIONS = [1, 2, 3, 5, 7, 10, 14].map((n) => ({ value: n, label: `${n} day${n === 1 ? '' : 's'} late` }));
const CONFIDENCE = [
  { name: 'confidence', value: 'high', label: 'High: it will make the date' },
  { name: 'confidence', value: 'medium', label: 'Medium: probably, but something could slip' },
  { name: 'confidence', value: 'low', label: 'Low: it is unlikely to make the date (shows as at risk)' },
];

const impactHead = { cells: ['Promise', 'Teams', 'Due', 'Would land', 'Late by', 'Because of'].map((c) => ({ key: c, content: c })) };

export const Details = ({ c, all, onClose, onAction, initialTab = 0 }) => {
  const [tab, setTab] = useState(initialTab);
  const [days, setDays] = useState(3);
  const [newDate, setNewDate] = useState('');
  const [newStatement, setNewStatement] = useState('');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [confidence, setConfidence] = useState(c.confidence ?? 'high');
  const [confidenceNote, setConfidenceNote] = useState('');
  const impact = useMemo(() => slipImpact(all, c.id, days), [all, c.id, days]);
  const t = teamsOf(c);
  const open = c.lifecycle !== 'fulfilled';
  const pending = c.pendingChange;

  const impactRows = (impact?.affected ?? []).map((a) => ({ key: a.id, cells: [
    { key: 's', content: (
      <Stack space="space.0">
        <Inline space="space.050" alignBlock="center">{issueLink(a.deliverableIssueKey)}
          {['high', 'critical'].includes(a.criticality) && <Lozenge appearance="removed">{a.criticality}</Lozenge>}</Inline>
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
          <Stack space="space.200">
            <Stack space="space.050">
              <Inline space="space.100" alignBlock="center" shouldWrap>
                <StatusLozenge status={statusOf(c)} />
                {pending && <Lozenge appearance="new">Change proposed</Lozenge>}
                {c.slips > 0 && <Lozenge appearance="moved">{`Date moved ${c.slips}×`}</Lozenge>}
                <Text>{`Due ${c.committedDate}${c.forecastOn && c.forecastOn !== c.committedDate ? ` · expected ${c.forecastOn}` : ''}`}</Text>
              </Inline>
              <Text>{c.statement}</Text>
            </Stack>

            <Tabs id={`details-${c.id}`} selected={tab} onChange={setTab}>
              <TabList>
                <Tab>What if it slips</Tab>
                <Tab>{pending ? 'Change (waiting)' : 'Change'}</Tab>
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
                              <Button appearance="primary" onClick={() => onAction('decideChange', { id: c.id, accept: true, note },
                                (r) => r.message)}>Accept change</Button>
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
                      {newDate && impact && (
                        <Text size="small">{`Tip: check the "What if it slips" tab to see what a later date moves for the teams waiting.`}</Text>
                      )}
                    </Stack>
                  )}
                  {!pending && !c.canPropose && (
                    <Text>{open ? 'Only the owner, the person who recorded the promise, or a project admin can propose a change.' : 'This promise is delivered.'}</Text>
                  )}
                </Stack>
              </TabPanel>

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
          {tab === 1 && !pending && c.canPropose && (
            <Button appearance="primary" isDisabled={!reason.trim() || (!newDate && !newStatement.trim())}
              onClick={() => onAction('proposeChange', { id: c.id, newDate: newDate || null, newStatement, reason }, (r) => r.message)}>
              Propose change
            </Button>
          )}
          {tab === 2 && c.isOwner && open && c.confirmation === 'confirmed' && (
            <Button appearance="primary" onClick={() => onAction('setConfidence', { id: c.id, level: confidence, note: confidenceNote },
              (r) => r.message)}>Save confidence</Button>
          )}
          <Button appearance="subtle" onClick={onClose}>Close</Button>
        </ModalFooter>
      </Modal>
    </ModalTransition>
  );
};

