import React, { useState } from 'react';
import {
  Button, Checkbox, DatePicker, HelperMessage, Label, Modal, ModalBody, ModalFooter, ModalHeader, ModalTitle,
  ModalTransition, SectionMessage, Select, Stack, Text, TextArea, Textfield, UserPicker,
} from '@forge/react';
import { invoke } from '@forge/bridge';

// "New commitment" form. Saves through createCommitment (src/resolvers/board.js), which checks the
// issues as the user and stores a proposal, or a confirmed commitment when "Confirm now" is allowed.

const CRITICALITY = [
  { label: 'Low', value: 'low' }, { label: 'Normal', value: 'normal' },
  { label: 'High: escalate to the PM if breached', value: 'high' },
  { label: 'Critical: escalate to the PM if breached, weighs most in urgency', value: 'critical' },
];
const inDays = (today, n) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const Field = ({ id, label, required, help, children }) => (
  <Stack space="space.050">
    <Label labelFor={id}>{required ? `${label} *` : label}</Label>
    {children}
    {help && <HelperMessage>{help}</HelperMessage>}
  </Stack>
);

export const NewCommitment = ({ board, preset = {}, onClose, onCreated }) => {
  const [form, setForm] = useState({
    statement: '', deliverableIssueKey: board.scope.projectKey ? `${board.scope.projectKey}-` : '',
    dependentIssueKeys: '', committedDate: inDays(board.today, 14), criticality: 'normal',
    providerTeam: preset.providerTeam ?? '', recipientTeam: preset.recipientTeam ?? '',
    ownerId: board.me, confirmNow: false,
  });
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));
  const fromEvent = (k) => (e) => set(k)(e.target.value);

  const teams = [...new Set(board.commitments.flatMap((c) => [c.providerTeam, c.recipientTeam,
    c.jiraProviderTeam?.name, c.jiraRecipientTeam?.name]).filter(Boolean))].sort();
  const teamHelp = teams.length ? `Teams already on the map: ${teams.join(', ')}` : 'For example Platform, Payments.';

  const submit = async () => {
    setSaving(true); setError(null);
    try {
      const r = await invoke('createCommitment', form);
      if (r?.error) setError(r.error); else onCreated(r);
    } catch (e) { setError(String(e)); }
    setSaving(false);
  };

  return (
    <ModalTransition>
      <Modal onClose={onClose} width="large">
        <ModalHeader><ModalTitle>New commitment</ModalTitle></ModalHeader>
        <ModalBody>
          <Stack space="space.200">
            <Text>Record a promise one team made to another. It is tracked against the deliverable issue and every issue waiting on it.</Text>
            {error && <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>}
            <Field id="statement" label="What is promised" required help="One sentence, as the teams agreed it.">
              <TextArea id="statement" value={form.statement} maxLength={300} onChange={fromEvent('statement')}
                placeholder="Platform delivers the auth token service to Payments" />
            </Field>
            <Field id="providerTeam" label="Providing team" help={teamHelp}>
              <Textfield id="providerTeam" value={form.providerTeam} maxLength={100} onChange={fromEvent('providerTeam')} />
            </Field>
            <Field id="recipientTeam" label="Waiting team">
              <Textfield id="recipientTeam" value={form.recipientTeam} maxLength={100} onChange={fromEvent('recipientTeam')} />
            </Field>
            <Field id="deliverable" label="Deliverable issue" required
              help={board.scope.projectKey ? `An issue in ${board.scope.projectKey} that delivers the promise.` : 'The Jira issue that delivers the promise.'}>
              <Textfield id="deliverable" value={form.deliverableIssueKey} onChange={fromEvent('deliverableIssueKey')} />
            </Field>
            <Field id="dependents" label="Waiting issues" help="Issue keys that cannot finish without it, separated by commas. Their due dates feed the risk check.">
              <Textfield id="dependents" value={form.dependentIssueKeys} onChange={fromEvent('dependentIssueKeys')} placeholder="C2D-14, C2D-15" />
            </Field>
            <Field id="date" label="Committed date" required>
              <DatePicker id="date" value={form.committedDate} minDate={board.today} onChange={set('committedDate')} />
            </Field>
            <Field id="criticality" label="Criticality">
              <Select id="criticality" options={CRITICALITY} value={CRITICALITY.find((o) => o.value === form.criticality)}
                onChange={(o) => set('criticality')(o?.value ?? 'normal')} />
            </Field>
            <UserPicker label="Owner" name="ownerId" defaultValue={board.me}
              description="The person accountable for the promise. Defaults to you."
              onChange={(u) => set('ownerId')(u?.id ?? board.me)} />
            <Checkbox label="Confirm now (you are the owner, or a project administrator)" isChecked={form.confirmNow}
              onChange={() => set('confirmNow')(!form.confirmNow)} />
            {!form.confirmNow && <Text size="small">Without confirmation it is saved as a proposal: shown on the map, but not scored or escalated until the owner confirms it.</Text>}
          </Stack>
        </ModalBody>
        <ModalFooter>
          <Button appearance="subtle" onClick={onClose}>Cancel</Button>
          <Button appearance="primary" isDisabled={saving} onClick={submit}>{saving ? 'Saving…' : 'Create commitment'}</Button>
        </ModalFooter>
      </Modal>
    </ModalTransition>
  );
};
