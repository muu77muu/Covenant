import React, { useEffect, useMemo, useState } from 'react';
import {
  Button, Checkbox, DatePicker, DynamicTable, Heading, HelperMessage, Inline, Label, Lozenge, Modal, ModalBody,
  ModalFooter, ModalHeader, ModalTitle, ModalTransition, SectionMessage, Select, Spinner, Stack, Text, TextArea,
  UserPicker,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { planCommitment } from '../../engine/planning.js';

// "New commitment" form.
//  - Issues and teams are picked from suggestions (open issues in scope, teams already on the map or
//    in Jira's Team field), and any other value can still be typed.
//  - Once a deliverable is picked, the form loads every task involved from Jira and shows their
//    deadlines, a suggested committed date and what each date would make late (engine/planning.js).
//  - Without "Confirm now", the person picks who in the space should confirm it; Covenant @mentions
//    them on the issue. Saved through createCommitment (src/resolvers/board.js).

const CRITICALITY = [
  { label: 'Low', value: 'low' }, { label: 'Normal', value: 'normal' },
  { label: 'High: escalated to the PM if breached', value: 'high' },
  { label: 'Critical: escalated if breached, weighs most in urgency', value: 'critical' },
];
const ISSUE_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const Field = ({ id, label, required, help, children }) => (
  <Stack space="space.050">
    <Label labelFor={id}>{required ? `${label} *` : label}</Label>
    {children}
    {help && <HelperMessage>{help}</HelperMessage>}
  </Stack>
);

// A Select that offers suggestions but also accepts whatever is typed ("Use …").
const Combo = ({ id, value, options, onChange, placeholder, isMulti, normalize = (v) => v }) => {
  const [typed, setTyped] = useState('');
  const t = normalize(typed.trim());
  const known = (v) => options.some((o) => o.value.toLowerCase() === v.toLowerCase());
  const opts = t && !known(t) ? [{ label: `Use "${t}"`, value: t }, ...options] : options;
  const toOption = (v) => options.find((o) => o.value === v) ?? { label: v, value: v };
  return (
    <Select id={id} isSearchable isClearable isMulti={isMulti} placeholder={placeholder} options={opts}
      value={isMulti ? (value ?? []).map(toOption) : value ? toOption(value) : null}
      onInputChange={(v, meta) => { if (!meta?.action || meta.action === 'input-change') setTyped(v ?? ''); }}
      onChange={(o) => { setTyped(''); onChange(isMulti ? (o ?? []).map((x) => x.value) : o?.value ?? ''); }} />
  );
};

const issueLabel = (i) => [i.key, i.summary, i.dueDate ? `due ${i.dueDate}` : 'no due date',
  i.assignee ? i.assignee.displayName : null].filter(Boolean).join(' · ');

export const NewCommitment = ({ board, preset = {}, onClose, onCreated }) => {
  const [form, setForm] = useState({
    statement: '', deliverableIssueKey: '', dependentIssueKeys: [], committedDate: '', criticality: 'normal',
    providerTeam: preset.providerTeam ?? '', recipientTeam: preset.recipientTeam ?? '',
    ownerId: board.me, confirmingTeam: '', confirmNow: false,
  });
  const [options, setOptions] = useState(null);   // getCreateOptions
  const [ctx, setCtx] = useState(null);           // planCommitment: graph, issues, people
  const [loadingPlan, setLoadingPlan] = useState(false);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));

  useEffect(() => { invoke('getCreateOptions').then((r) => setOptions(r?.error ? { issues: [], jiraTeams: [], people: [] } : r)); }, []);

  // Load the tasks around the deliverable whenever it or the waiting issues change.
  useEffect(() => {
    const key = form.deliverableIssueKey;
    if (!ISSUE_KEY.test(key)) { setCtx(null); return; }
    let live = true;
    setLoadingPlan(true);
    invoke('planCommitment', { deliverableIssueKey: key, dependentIssueKeys: form.dependentIssueKeys }).then((r) => {
      if (!live) return;
      setLoadingPlan(false);
      if (r?.error) { setCtx(null); setError(r.error); return; }
      setError(null);
      setCtx(r);
      // Prefill from Jira, never overwriting what the person chose.
      const root = r.graph[key];
      setForm((f) => {
        const waiting = f.dependentIssueKeys.length ? f.dependentIssueKeys : (root?.blocks ?? []).slice(0, 10);
        const waitingTeam = waiting.map((k) => r.graph[k]?.team).find(Boolean);
        return { ...f, dependentIssueKeys: waiting,
          providerTeam: f.providerTeam || root?.team || '', recipientTeam: f.recipientTeam || waitingTeam || '',
          statement: f.statement || (r.issues[key] ? `Deliver "${r.issues[key].summary}"` : '') };
      });
    });
    return () => { live = false; };
  }, [form.deliverableIssueKey, form.dependentIssueKeys.join(',')]);

  const plan = useMemo(() => (ctx ? planCommitment({ deliverableKey: form.deliverableIssueKey,
    waitingKeys: form.dependentIssueKeys, graph: ctx.graph, today: board.today, committedDate: form.committedDate }) : null),
  [ctx, form.deliverableIssueKey, form.dependentIssueKeys.join(','), form.committedDate]);

  // ---------- suggestions ----------
  const issueOptions = useMemo(() => {
    const list = [...(options?.issues ?? [])];
    for (const [k, i] of Object.entries(ctx?.issues ?? {})) if (!list.some((x) => x.key === k)) list.push(i);
    return list.map((i) => ({ value: i.key, label: issueLabel(i) }));
  }, [options, ctx]);
  const teamOptions = useMemo(() => {
    const src = new Map();
    const add = (name, why) => { if (name && !src.has(name)) src.set(name, why); };
    for (const t of Object.values(ctx?.graph ?? {})) add(t.team, 'Jira Team field on a related task');
    for (const c of board.commitments) { add(c.providerTeam, 'on the map'); add(c.recipientTeam, 'on the map');
      add(c.jiraProviderTeam?.name, 'Jira Team field'); add(c.jiraRecipientTeam?.name, 'Jira Team field'); }
    for (const t of options?.jiraTeams ?? []) add(t, 'Jira Team field');
    return [...src].map(([name, why]) => ({ value: name, label: `${name} (${why})` }));
  }, [ctx, options, board.commitments]);
  const people = (ctx?.people?.length ? ctx.people : options?.people) ?? [];

  const submit = async () => {
    setSaving(true); setError(null);
    try {
      const r = await invoke('createCommitment', { ...form, committedDate: form.committedDate || plan?.suggested || '' });
      if (r?.error) setError(r.error); else onCreated(r);
    } catch (e) { setError(String(e)); }
    setSaving(false);
  };

  const timeline = plan && ctx ? [
    { issueKey: form.deliverableIssueKey, dueDate: plan.planned, remainingDays: ctx.graph[form.deliverableIssueKey]?.remainingDays,
      finishIfCommitted: form.committedDate || plan.suggested, lateDays: null, isDeliverable: true },
    ...plan.rows,
  ] : [];
  const timelineHead = { cells: ['Task', 'Summary', 'Assignee', 'Status', 'Due', 'Work left', 'Finishes', 'On time?'].map((c) => ({ key: c, content: c })) };
  const timelineRows = timeline.map((r) => {
    const i = ctx.issues[r.issueKey] ?? {};
    return { key: r.issueKey, cells: [
      { key: 'k', content: <Text>{r.isDeliverable ? `${r.issueKey} (deliverable)` : r.issueKey}</Text> },
      { key: 's', content: i.summary ?? '' }, { key: 'a', content: i.assignee?.displayName ?? 'Unassigned' },
      { key: 'st', content: i.status ?? '' }, { key: 'd', content: r.dueDate ?? 'none' },
      { key: 'w', content: r.remainingDays != null ? `${r.remainingDays} d` : 'not estimated' },
      { key: 'f', content: r.finishIfCommitted ?? '' },
      { key: 'o', content: r.isDeliverable ? <Text>–</Text>
        : r.lateDays > 0 ? <Lozenge appearance="removed">{`${r.lateDays} d late`}</Lozenge>
          : r.dueDate ? <Lozenge appearance="success">on time</Lozenge> : <Lozenge>no due date</Lozenge> },
    ] };
  });

  return (
    <ModalTransition>
      <Modal onClose={onClose} width="x-large">
        <ModalHeader><ModalTitle>New commitment</ModalTitle></ModalHeader>
        <ModalBody>
          <Stack space="space.200">
            <Text>Record a promise one team made to another. Pick the deliverable first: Covenant reads its deadlines and the tasks waiting on it from Jira, and suggests a date that keeps them on time.</Text>
            {error && <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>}
            {!options && <Spinner size="small" label="Loading suggestions" />}

            <Heading as="h4">1. What is delivered</Heading>
            <Field id="deliverable" label="Deliverable issue" required
              help={board.scope.projectKey ? `Open issues in ${board.scope.projectKey}, soonest due first. Type any other key to use it.` : 'Recently updated open issues. Type any other key to use it.'}>
              <Combo id="deliverable" value={form.deliverableIssueKey} options={issueOptions} placeholder="Search or type an issue key"
                normalize={(v) => v.toUpperCase()} onChange={(v) => setForm((f) => ({ ...f, deliverableIssueKey: v, dependentIssueKeys: [], committedDate: '' }))} />
            </Field>
            <Field id="dependents" label="Waiting issues" help="Pre-filled from the deliverable's Blocks links. Add or remove any; their due dates drive the suggested date.">
              <Combo id="dependents" isMulti value={form.dependentIssueKeys} normalize={(v) => v.toUpperCase()}
                options={issueOptions.filter((o) => o.value !== form.deliverableIssueKey)} placeholder="Issues that cannot finish without it"
                onChange={(v) => set('dependentIssueKeys')(v.filter((k) => ISSUE_KEY.test(k)).slice(0, 10))} />
            </Field>
            <Field id="statement" label="What is promised" required help="One sentence, as the teams agreed it.">
              <TextArea id="statement" value={form.statement} maxLength={300} onChange={(e) => set('statement')(e.target.value)}
                placeholder="Platform delivers the auth token service to Payments" />
            </Field>

            <Heading as="h4">2. Between which teams</Heading>
            <Inline space="space.200" shouldWrap>
              <Field id="providerTeam" label="Providing team" help="Suggested from Jira's Team field and the map; type a new one if needed.">
                <Combo id="providerTeam" value={form.providerTeam} options={teamOptions} placeholder="Who delivers" onChange={set('providerTeam')} />
              </Field>
              <Field id="recipientTeam" label="Waiting team" help="Can be an outside party, for example a vendor or a customer.">
                <Combo id="recipientTeam" value={form.recipientTeam} options={teamOptions} placeholder="Who is waiting" onChange={set('recipientTeam')} />
              </Field>
            </Inline>

            <Heading as="h4">3. When</Heading>
            {loadingPlan && <Spinner size="small" label="Reading deadlines from Jira" />}
            {!form.deliverableIssueKey && <Text>Pick a deliverable to see the deadlines of every task involved.</Text>}
            {plan && (
              <Stack space="space.100">
                <SectionMessage appearance={plan.warnings.length ? 'warning' : 'information'}>
                  <Stack space="space.050">
                    <Text>{plan.suggested ? `Suggested committed date: ${plan.suggested}.` : 'No due dates found on these tasks, so there is nothing to check the date against.'}</Text>
                    {plan.latestSafe && <Text>{`Latest date that keeps every waiting task on time: ${plan.latestSafe} (set by ${plan.binding.issueKey}, due ${plan.binding.dueDate}).`}</Text>}
                    {plan.earliest && <Text>{`Earliest realistic finish from the remaining estimate: ${plan.earliest}.`}</Text>}
                    {plan.planned && <Text>{`${form.deliverableIssueKey} is due in Jira on ${plan.planned}.`}</Text>}
                    {plan.warnings.map((w) => <Text key={w}>{`⚠ ${w}`}</Text>)}
                  </Stack>
                </SectionMessage>
                {timelineRows.length > 1 && <DynamicTable head={timelineHead} rows={timelineRows} label="Deadlines of the tasks involved" />}
              </Stack>
            )}
            <Inline space="space.200" alignBlock="end" shouldWrap>
              <Field id="date" label="Committed date" required help={plan?.suggested && !form.committedDate ? `Leave empty to use the suggestion (${plan.suggested}).` : undefined}>
                <DatePicker id="date" value={form.committedDate} minDate={board.today} onChange={set('committedDate')} />
              </Field>
              {plan?.suggested && form.committedDate !== plan.suggested && (
                <Button onClick={() => set('committedDate')(plan.suggested)}>{`Use ${plan.suggested}`}</Button>
              )}
              {plan?.latestSafe && plan.latestSafe !== plan.suggested && form.committedDate !== plan.latestSafe && (
                <Button appearance="subtle" onClick={() => set('committedDate')(plan.latestSafe)}>{`Use latest safe date ${plan.latestSafe}`}</Button>
              )}
              {!plan && <Button appearance="subtle" onClick={() => set('committedDate')(addDays(board.today, 14))}>In two weeks</Button>}
            </Inline>
            <Field id="criticality" label="Criticality">
              <Select id="criticality" options={CRITICALITY} value={CRITICALITY.find((o) => o.value === form.criticality)}
                onChange={(o) => set('criticality')(o?.value ?? 'normal')} />
            </Field>

            <Heading as="h4">4. Who stands behind it</Heading>
            <Checkbox label="Confirm now (I am the owner, or a project administrator confirming for them)" isChecked={form.confirmNow}
              onChange={() => set('confirmNow')(!form.confirmNow)} />
            <Text>{form.confirmNow
              ? 'Owner: the person accountable for the promise.'
              : 'Ask someone to confirm it: Covenant @mentions them on the deliverable. Until they confirm, it shows on the map as awaiting confirmation and is not scored.'}</Text>
            {people.length > 0 && (
              <Stack space="space.050">
                <Text size="small">Suggested from the tasks above and the space:</Text>
                <Inline space="space.100" shouldWrap>
                  {people.map((p) => (
                    <Button key={p.accountId} spacing="compact" isSelected={form.ownerId === p.accountId}
                      onClick={() => set('ownerId')(p.accountId)}>{`${p.displayName} · ${p.why}`}</Button>
                  ))}
                  <Button spacing="compact" isSelected={form.ownerId === board.me} onClick={() => set('ownerId')(board.me)}>Me</Button>
                </Inline>
              </Stack>
            )}
            <UserPicker label={form.confirmNow ? 'Owner (someone else)' : 'Ask someone else'} name="ownerId"
              description="Search anyone on the site." onChange={(u) => set('ownerId')(u?.id ?? board.me)} />
            {!form.confirmNow && (
              <Field id="confirmingTeam" label="On behalf of team" help="The team that person speaks for; defaults to the providing team.">
                <Combo id="confirmingTeam" value={form.confirmingTeam || form.providerTeam} options={teamOptions}
                  placeholder="Team" onChange={set('confirmingTeam')} />
              </Field>
            )}
          </Stack>
        </ModalBody>
        <ModalFooter>
          <Button appearance="subtle" onClick={onClose}>Cancel</Button>
          <Button appearance="primary" isDisabled={saving} onClick={submit}>
            {saving ? 'Saving…' : form.confirmNow ? 'Create and confirm' : form.ownerId !== board.me ? 'Create and ask to confirm' : 'Create proposal'}
          </Button>
        </ModalFooter>
      </Modal>
    </ModalTransition>
  );
};
