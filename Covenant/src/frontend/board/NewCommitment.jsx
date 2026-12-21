import React, { useEffect, useMemo, useState } from 'react';
import {
  Button, DatePicker, DynamicTable, Heading, HelperMessage, Inline, Label, Lozenge, Modal, ModalBody,
  ModalFooter, ModalHeader, ModalTitle, ModalTransition, RadioGroup, SectionMessage, Select, Spinner, Stack, Text,
  TextArea, UserPicker,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { planCommitment } from '../../engine/planning.js';
import { teamOfTask } from '../../engine/graphLayout.js';
import { teamKey, teamsOf } from '../../engine/teams.js';

// "New commitment" form, in four steps:
//  1. What is delivered: the deliverable issue and the issues waiting on it (suggested, or typed).
//  2. Between which teams: suggested team names (or typed); picking a team lists that team's tasks.
//  3. When: Covenant reads every involved task's deadline from Jira and suggests a committed date
//     (engine/planning.js), and the person sets how critical the promise is.
//  4. Who confirms it: the creator, or someone else (suggested from the teams involved), whom
//     Covenant @mentions on the issue. Saved through createCommitment (src/resolvers/board.js).

// What criticality means, shown in the form so people choose it consistently.
const CRITICALITY = [
  { value: 'low', label: 'Low', help: 'Nice to have. Slipping it barely affects the waiting team. Counts least toward urgency; a breach is not escalated.' },
  { value: 'normal', label: 'Normal', help: 'The default for an ordinary promise between teams. Reminders and at-risk escalations apply; a breach is not escalated.' },
  { value: 'high', label: 'High', help: 'The waiting team cannot meet its own commitments without it. Counts more toward urgency; a breach is escalated to the escalation contact.' },
  { value: 'critical', label: 'Critical', help: 'A customer, launch or compliance date depends on it. Counts most toward urgency; a breach is escalated immediately.' },
];
// Who owns the promise. Either way it is created "awaiting confirmation"; the owner then confirms it.
const WHO = [
  { name: 'who', value: 'other', label: 'Someone else is accountable: ask them to confirm it' },
  { name: 'who', value: 'me', label: 'I am accountable for it: I will confirm it' },
];
const ISSUE_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;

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
  // preset: values to start from, e.g. a team pair picked on the map, or a suggested promise
  // (Suggestions tab), which also brings the deliverable, the waiting issue, a date and an owner.
  const [form, setForm] = useState({
    statement: preset.statement ?? '', deliverableIssueKey: preset.deliverableIssueKey ?? '',
    dependentIssueKeys: preset.dependentIssueKeys ?? [], committedDate: preset.committedDate ?? '', criticality: 'normal',
    providerTeam: preset.providerTeam ?? '', recipientTeam: preset.recipientTeam ?? '',
    who: preset.ownerId && preset.ownerId === board.me ? 'me' : 'other',
    ownerId: preset.ownerId && preset.ownerId !== board.me ? preset.ownerId : null, confirmingTeam: '',
    fromSuggestion: Boolean(preset.fromSuggestion),
  });
  const [options, setOptions] = useState(null);   // getCreateOptions: issues, jiraTeams, people, owners
  const [ctx, setCtx] = useState(null);           // planCommitment: graph, issues, people
  const [loadingPlan, setLoadingPlan] = useState(false);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));

  useEffect(() => {
    invoke('getCreateOptions').then((r) => setOptions(r?.error ? { issues: [], jiraTeams: [], people: [], owners: {} } : r));
  }, []);

  // ---------- teams and tasks known to the form ----------
  const allIssues = useMemo(() => {
    const m = new Map((options?.issues ?? []).map((i) => [i.key, i]));
    for (const [k, i] of Object.entries(ctx?.issues ?? {})) if (!m.has(k)) m.set(k, i);
    return [...m.values()];
  }, [options, ctx]);
  const teamNames = useMemo(() => {
    const names = new Set();
    for (const c of board.commitments) { const t = teamsOf(c); [t.provider, t.recipient].forEach((x) => x.known && names.add(x.name)); }
    for (const t of options?.jiraTeams ?? []) names.add(t);
    for (const t of Object.values(ctx?.graph ?? {})) if (t.team) names.add(t.team);
    return [...names].sort();
  }, [board.commitments, options, ctx]);
  const teamOf = (i) => teamOfTask(i.key, i, board.commitments, teamNames);
  const tasksOf = (team) => (team ? allIssues.filter((i) => teamKey(teamOf(i)) === teamKey(team)) : []);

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
      const teamFor = (k) => (r.issues[k] ? teamOfTask(k, r.issues[k], board.commitments, teamNames) : r.graph[k]?.team);
      setForm((f) => {
        const waiting = f.dependentIssueKeys.length ? f.dependentIssueKeys : (root?.blocks ?? []).slice(0, 10);
        return { ...f, dependentIssueKeys: waiting,
          providerTeam: f.providerTeam || teamFor(key) || '',
          recipientTeam: f.recipientTeam || waiting.map(teamFor).find(Boolean) || '',
          statement: f.statement || (r.issues[key] ? `Deliver "${r.issues[key].summary}"` : '') };
      });
    });
    return () => { live = false; };
  }, [form.deliverableIssueKey, form.dependentIssueKeys.join(',')]);

  const plan = useMemo(() => (ctx ? planCommitment({ deliverableKey: form.deliverableIssueKey,
    waitingKeys: form.dependentIssueKeys, graph: ctx.graph, today: board.today, committedDate: form.committedDate }) : null),
  [ctx, form.deliverableIssueKey, form.dependentIssueKeys.join(','), form.committedDate]);

  // ---------- suggestions ----------
  const issueOptions = allIssues.map((i) => ({ value: i.key, label: issueLabel(i) }));
  // The chosen team's tasks come first in a dropdown (marked with the team), then every other issue.
  const teamFirst = (team) => {
    const mine = new Set(tasksOf(team).map((i) => i.key));
    return [...allIssues.filter((i) => mine.has(i.key)).map((i) => ({ value: i.key, label: `${team} · ${issueLabel(i)}` })),
      ...issueOptions.filter((o) => !mine.has(o.value))];
  };
  const deliverableOptions = teamFirst(form.providerTeam);
  const waitingOptions = teamFirst(form.recipientTeam).filter((o) => o.value !== form.deliverableIssueKey);
  const teamOptions = teamNames.map((t) => ({ value: t, label: t }));

  // People to ask, grouped by the teams involved; never the creator (they pick "I am accountable").
  const peopleGroups = useMemo(() => {
    const seen = new Set([board.me]);
    const take = (list) => list.filter((p) => p.accountId && !seen.has(p.accountId) && seen.add(p.accountId));
    const owners = options?.owners ?? {};
    const forTeam = (team) => {
      if (!team) return [];
      const fromTasks = tasksOf(team).filter((i) => i.assignee).map((i) => ({ ...i.assignee, why: `assignee of ${i.key}` }));
      const fromPromises = board.commitments.filter((c) => c.ownerId && teamKey(teamsOf(c).provider.name) === teamKey(team))
        .map((c) => ({ accountId: c.ownerId, displayName: owners[c.ownerId], why: `owns a ${team} promise` }))
        .filter((p) => p.displayName);
      return take([...fromTasks, ...fromPromises]);
    };
    const groups = [
      { title: form.providerTeam ? `${form.providerTeam} (providing team)` : null, people: forTeam(form.providerTeam) },
      { title: form.recipientTeam ? `${form.recipientTeam} (waiting team)` : null, people: forTeam(form.recipientTeam) },
      { title: 'Others in the space', people: take((ctx?.people?.length ? ctx.people : options?.people) ?? []) },
    ];
    return groups.filter((g) => g.title && g.people.length);
  }, [options, ctx, form.providerTeam, form.recipientTeam, allIssues]);

  const ownerId = form.who === 'me' ? board.me : form.ownerId;
  const submit = async () => {
    if (!ownerId) { setError('Choose who should confirm this promise.'); return; }
    setSaving(true); setError(null);
    try {
      const r = await invoke('createCommitment', { ...form, ownerId,
        committedDate: form.committedDate || plan?.suggested || '' });
      if (r?.error) setError(r.error); else onCreated(r);
    } catch (e) { setError(String(e)); }
    setSaving(false);
  };

  // ---------- pieces ----------
  const TeamTasks = ({ team, role, actionLabel, onPick, chosen }) => {
    const list = tasksOf(team).slice(0, 8);
    if (!team) return null;
    return (
      <Stack space="space.050">
        <Text size="small" weight="semibold">{`Tasks of ${team} (${role})`}</Text>
        {list.length === 0
          ? <Text size="small">No open tasks found for this team (by Jira Team field, a team label, or earlier promises).</Text>
          : list.map((i) => (
            <Inline key={i.key} space="space.100" alignBlock="center">
              <Button spacing="compact" isSelected={chosen(i.key)} onClick={() => onPick(i.key)}>{chosen(i.key) ? 'Selected' : actionLabel}</Button>
              <Text size="small">{issueLabel(i)}</Text>
            </Inline>
          ))}
      </Stack>
    );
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
  const crit = CRITICALITY.find((o) => o.value === form.criticality);

  return (
    <ModalTransition>
      <Modal onClose={onClose} width="x-large">
        <ModalHeader><ModalTitle>New commitment</ModalTitle></ModalHeader>
        <ModalBody>
          <Stack space="space.200">
            <Text>Record a promise one team made to another. Covenant reads the deadlines of every task involved from Jira and suggests a date that keeps them on time.</Text>
            {error && <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>}
            {!options && <Spinner size="small" label="Loading suggestions" />}

            <Heading as="h4">1. Between which teams</Heading>
            <Text>Start with the teams: their open tasks are listed below each one, and come first in the issue lists in step 2.</Text>
            <Inline space="space.300" shouldWrap alignBlock="start">
              <Stack space="space.100">
                <Field id="providerTeam" label="Providing team" help="Type a new name if it is not listed.">
                  <Combo id="providerTeam" value={form.providerTeam} options={teamOptions} placeholder="Who delivers" onChange={set('providerTeam')} />
                </Field>
                <TeamTasks team={form.providerTeam} role="providing team" actionLabel="Use as deliverable"
                  chosen={(k) => form.deliverableIssueKey === k}
                  onPick={(k) => setForm((f) => ({ ...f, deliverableIssueKey: k, dependentIssueKeys: [], committedDate: '' }))} />
              </Stack>
              <Stack space="space.100">
                <Field id="recipientTeam" label="Waiting team" help="Can be an outside party, such as a vendor or a customer.">
                  <Combo id="recipientTeam" value={form.recipientTeam} options={teamOptions} placeholder="Who is waiting" onChange={set('recipientTeam')} />
                </Field>
                <TeamTasks team={form.recipientTeam} role="waiting team" actionLabel="Add as waiting issue"
                  chosen={(k) => form.dependentIssueKeys.includes(k)}
                  onPick={(k) => set('dependentIssueKeys')(form.dependentIssueKeys.includes(k)
                    ? form.dependentIssueKeys.filter((x) => x !== k) : [...form.dependentIssueKeys, k].slice(0, 10))} />
              </Stack>
            </Inline>

            <Heading as="h4">2. What is delivered</Heading>
            <Field id="deliverable" label="Deliverable issue" required
              help={board.scope.projectKey ? `Open issues in ${board.scope.projectKey}, soonest due first. Type any other key to use it.` : 'Recently updated open issues. Type any other key to use it.'}>
              <Combo id="deliverable" value={form.deliverableIssueKey} options={deliverableOptions} placeholder={form.providerTeam ? `Tasks of ${form.providerTeam} first, or type any key` : "Search or type an issue key"}
                normalize={(v) => v.toUpperCase()} onChange={(v) => setForm((f) => ({ ...f, deliverableIssueKey: v, dependentIssueKeys: [], committedDate: '' }))} />
            </Field>
            <Field id="dependents" label="Waiting issues" help="Pre-filled from the deliverable's Blocks links. Add or remove any; their due dates drive the suggested date.">
              <Combo id="dependents" isMulti value={form.dependentIssueKeys} normalize={(v) => v.toUpperCase()}
                options={waitingOptions} placeholder="Issues that cannot finish without it"
                onChange={(v) => set('dependentIssueKeys')(v.filter((k) => ISSUE_KEY.test(k)).slice(0, 10))} />
            </Field>
            <Field id="statement" label="What is promised" required help="One sentence, as the teams agreed it.">
              <TextArea id="statement" value={form.statement} maxLength={300} onChange={(e) => set('statement')(e.target.value)}
                placeholder="Platform delivers the auth token service to Payments" />
            </Field>

            <Heading as="h4">3. When, and how critical</Heading>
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
            </Inline>
            <Field id="criticality" label="Criticality"
              help="How much it matters if this promise slips. It scales the urgency score and decides whether a breach is escalated.">
              <Select id="criticality" options={CRITICALITY.map(({ value, label }) => ({ value, label }))}
                value={{ value: crit.value, label: crit.label }} onChange={(o) => set('criticality')(o?.value ?? 'normal')} />
            </Field>
            <Stack space="space.050">
              {CRITICALITY.map((o) => (
                <Text key={o.value} size="small" weight={o.value === form.criticality ? 'semibold' : 'regular'}>{`${o.label}: ${o.help}`}</Text>
              ))}
            </Stack>

            <Heading as="h4">4. Who confirms it</Heading>
            <Text>New promises start as "Awaiting confirmation". They are tracked, scored and escalated once the person accountable (or a project admin) confirms them.</Text>
            <RadioGroup name="who" options={WHO} value={form.who}
              onChange={(e) => setForm((f) => ({ ...f, who: e.target.value, ownerId: null }))} />
            {form.who !== 'me' && (
              <Stack space="space.100">
                <Text>Who should confirm it? Covenant @mentions them on the deliverable issue.</Text>
                {peopleGroups.map((g) => (
                  <Stack key={g.title} space="space.050">
                    <Text size="small" weight="semibold">{g.title}</Text>
                    <Inline space="space.100" shouldWrap>
                      {g.people.map((p) => (
                        <Button key={p.accountId} spacing="compact" isSelected={form.ownerId === p.accountId}
                          onClick={() => set('ownerId')(p.accountId)}>{`${p.displayName} · ${p.why}`}</Button>
                      ))}
                    </Inline>
                  </Stack>
                ))}
                <UserPicker label="Or search for anyone" name="ownerId" defaultValue={preset.ownerId && preset.ownerId !== board.me ? preset.ownerId : undefined} onChange={(u) => set('ownerId')(u?.id ?? null)} />
                <Field id="confirmingTeam" label="They confirm for team" help="Defaults to the providing team.">
                  <Combo id="confirmingTeam" value={form.confirmingTeam || form.providerTeam} options={teamOptions}
                    placeholder="Team" onChange={set('confirmingTeam')} />
                </Field>
              </Stack>
            )}
          </Stack>
        </ModalBody>
        <ModalFooter>
          <Button appearance="subtle" onClick={onClose}>Cancel</Button>
          <Button appearance="primary" isDisabled={saving} onClick={submit}>
            {saving ? 'Saving…' : form.who === 'other' ? 'Create and ask to confirm' : 'Create'}
          </Button>
        </ModalFooter>
      </Modal>
    </ModalTransition>
  );
};
