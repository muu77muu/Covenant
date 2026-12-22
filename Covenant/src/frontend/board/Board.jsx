import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Box, Button, ButtonGroup, DynamicTable, Lozenge, EmptyState, Frame, Heading, HorizontalStackBarChart, Inline, Label,
  SectionMessage, SectionMessageAction, Select, Spinner, Stack, Tab, TabList, TabPanel, Tabs, Text, Textfield, Toggle, User,
  xcss,
} from '@forge/react';
import { events, invoke } from '@forge/bridge';
import {
  buildTeamMap, filterCommitments, activeFilterCount, NO_FILTERS, teamKey, teamLoops, teamsOf, loopWayOut, overloadedTeams,
} from '../../engine/teams.js';
import { describeChange } from '../../engine/history.js';
import { graphModel, layoutGraph, taskModel } from '../../engine/graphLayout.js';
import {
  STATUS, STATUS_ORDER, UrgencyLozenge, isHot, issueLink, reasonsOf, commitmentHead, commitmentRow, edgeHead, edgeRow, teamHead, teamRow,
  chainHead, chainRow, chartData, suggestionHead, suggestionRow,
} from './parts.jsx';
import { NewCommitment } from './NewCommitment.jsx';
import { Details } from './Details.jsx';

// The operator board shown on both Covenant pages:
//   project page (scope = one project) and global page "Covenant team dependencies" (every project).
// Filters apply to every tab, including the map.

// Must match resources/depgraph/src/main.js.
const EVT = { ready: 'covenant:map-ready', data: 'covenant:map-data', select: 'covenant:map-select', height: 'covenant:map-height' };

// Tab panels size to their content by default, so the map and tables changed width as their content
// changed (an empty table, a long statement). Stretching every panel to the full width keeps them
// exactly as wide as the "Needs attention" message above.
const FULL_WIDTH = xcss({ width: '100%', minWidth: '100%' });

const opt = (value, label) => ({ value, label });
const URGENCY_OPTIONS = [opt('critical', 'Critical only'), opt('high', 'High or above'), opt('medium', 'Medium or above'), opt('low', 'Any score')];
const DUE_OPTIONS = [opt('overdue', 'Overdue'), opt('7', 'Due within 7 days'), opt('14', 'Due within 14 days'), opt('30', 'Due within 30 days')];
const STATUS_OPTIONS = STATUS_ORDER.map((s) => opt(s, STATUS[s].label));

export const Board = ({ title, intro, adminActions }) => {
  const [board, setBoard] = useState(null);
  const [message, setMessage] = useState(null);
  const [busy, setBusy] = useState(false);
  const [filters, setFilters] = useState(NO_FILTERS);
  const [pair, setPair] = useState(null);           // arrow selected on the team map: { id, from, to }
  const [teamSel, setTeamSel] = useState(null);     // team selected on the team map: { id, name } (highlights; does not filter)
  const [loopSel, setLoopSel] = useState(null);     // loop (circular dependency) selected on the team map: { members, title }
  const [tab, setTab] = useState(0);
  const [creating, setCreating] = useState(null);   // null, or preset values for the form
  const [mapMode, setMapMode] = useState('teams');   // 'teams' | 'tasks': both maps share the one Frame
  const [tasks, setTasks] = useState(null);         // Jira tasks for the task map (getTaskGraph)
  const [taskSel, setTaskSel] = useState(null);     // task or link selected on the task map
  const [frameHeight, setFrameHeight] = useState(480); // px; the map frame reports the height it needs
  const [showFilters, setShowFilters] = useState(false); // the detailed filter bar is folded away by default
  const [details, setDetails] = useState(null);     // { c, tab }: the Details window for one commitment
  const [suggestions, setSuggestions] = useState(null); // getSuggestions: Jira Blocks links no promise covers yet

  const load = async () => {
    try {
      const r = await invoke('getBoard');
      if (r?.error) setMessage({ type: 'error', text: r.error }); else setBoard(r);
    } catch (e) { setMessage({ type: 'error', text: String(e) }); }
  };
  useEffect(() => { load(); }, []);
  const loadSuggestions = () => invoke('getSuggestions')
    .then((r) => setSuggestions(r?.error ? [] : r.suggestions ?? []))
    .catch(() => setSuggestions([]));
  useEffect(() => { loadSuggestions(); }, []);

  const run = async (name, payload, done) => {
    setBusy(true); setMessage(null);
    try {
      const r = await invoke(name, payload);
      setMessage(r?.error ? { type: 'error', text: r.error } : { type: 'success', text: done(r) });
      await load();
    } catch (e) { setMessage({ type: 'error', text: String(e) }); }
    setBusy(false);
  };

  // Runs a resolver that works in steps: it returns { next, offset } until it is done. Used by
  // "Load demo data", which needs several calls to stay within Forge's 25-second limit per call.
  const runSteps = async (name, describeStep, done) => {
    setBusy(true); setMessage(null);
    try {
      let payload = {};
      for (let i = 0; i < 30; i += 1) {
        const r = await invoke(name, payload);
        if (r?.error) { setMessage({ type: 'error', text: r.error }); break; }
        if (r?.done) { setMessage({ type: 'success', text: done(r) }); break; }
        setMessage({ type: 'information', text: describeStep(r) });
        payload = { step: r.next, offset: r.offset ?? 0, carry: r.carry };
      }
      await load();
    } catch (e) { setMessage({ type: 'error', text: String(e) }); }
    setBusy(false);
  };

  // ---------- derived data ----------
  const all = board?.commitments ?? [];
  const shown = useMemo(() => filterCommitments(all, filters, board?.today), [all, filters, board?.today]);
  const map = useMemo(() => buildTeamMap(shown), [shown]);
  const teamGraph = useMemo(() => layoutGraph(graphModel(shown)), [shown]);
  // Circular dependencies between teams (open promises, whatever the filters say): a loop means no
  // team in it can finish first, so it is listed under Needs attention.
  const openAll = useMemo(() => all.filter((c) => !c.restricted && c.lifecycle !== 'fulfilled'), [all]);
  const loops = useMemo(() => teamLoops(openAll).map((lp) => ({ ...lp, wayOut: loopWayOut(lp, openAll) })), [openAll]);
  // Teams with many open promises due soon and some already slipping (engine/teams.js overloadedTeams).
  const overloaded = useMemo(() => overloadedTeams(all, board?.today ?? new Date().toISOString().slice(0, 10)), [all, board?.today]);
  // Proposed changes this person can accept or reject.
  const toDecide = all.filter((c) => c.pendingChange && c.canDecide);
  // Proposals this person owns: only they (or a project admin) can make them count.
  const toConfirm = all.filter((c) => c.confirmation !== 'confirmed' && c.isOwner && c.lifecycle !== 'fulfilled');

  // Task map: the deliverables, waiting issues and downstream issues of the commitments on screen.
  const taskKeys = useMemo(() => [...new Set(shown.flatMap((c) => [c.deliverableIssueKey, ...(c.dependentIssueKeys ?? []),
    ...(c.impact ?? []).map((i) => i.issueKey)]))].sort(), [shown]);
  useEffect(() => {
    if (mapMode !== 'tasks' || !taskKeys.length) return;
    let live = true;
    invoke('getTaskGraph', { keys: taskKeys }).then((r) => { if (live) setTasks(r?.error ? { tasks: {} } : r); });
    return () => { live = false; };
  }, [mapMode, taskKeys.join(',')]);
  const taskGraph = useMemo(() => (tasks ? layoutGraph(taskModel(shown, Object.fromEntries(
    Object.entries(tasks.tasks).filter(([k]) => taskKeys.includes(k))), board?.today)) : null), [tasks, shown]);
  const graph = mapMode === 'tasks' ? taskGraph : teamGraph;
  const taskCommitments = taskSel?.kind === 'loop'
    ? shown.filter((c) => taskSel.members.includes(c.deliverableIssueKey)
      && (c.dependentIssueKeys ?? []).some((k) => taskSel.members.includes(k)))
    : taskSel ? shown.filter((c) => (taskSel.kind === 'node'
    ? c.deliverableIssueKey === taskSel.id || (c.dependentIssueKeys ?? []).includes(taskSel.id)
    : c.deliverableIssueKey === taskSel.from && (c.dependentIssueKeys ?? []).includes(taskSel.to))) : [];
  const pairEdge = pair ? map.edges.find((e) => e.key === pair.id) : null;
  const pairCommitments = pairEdge ? shown.filter((c) => {
    const t = teamsOf(c);
    return `${teamKey(t.provider.name)}->${teamKey(t.recipient.name)}` === pairEdge.key;
  }) : [];
  const teamNames = useMemo(() => [...new Set(all.flatMap((c) => {
    const t = teamsOf(c); return [t.provider.name, t.recipient.name];
  }))].sort(), [all]);

  // ---------- map frame wiring (Events API) ----------
  const latest = useRef(null);
  // Selecting on the map only highlights (the frame greys out the rest); it never filters, so the
  // map keeps its size and layout. Use "Show only this team" to filter the whole board.
  // A selected loop is remembered by its members; its frame id comes from the current layout.
  const sameMembers = (a, b) => a.length === b.length && a.every((m) => b.includes(m));
  const loopGroup = loopSel ? (teamGraph.groups ?? []).find((gr) => sameMembers(gr.members, loopSel.members)) : null;
  const selection = mapMode === 'tasks' ? (taskSel ?? { kind: 'none' })
    : loopGroup ? { kind: 'loop', id: loopGroup.id, members: loopGroup.members }
    : teamSel ? { kind: 'node', id: teamSel.id }
      : pairEdge ? { kind: 'pair', id: pairEdge.key, from: pairEdge.from, to: pairEdge.to } : { kind: 'none' };
  latest.current = { mode: mapMode, graph, selected: selection };
  useEffect(() => { events.emit(EVT.data, latest.current); }, [graph, mapMode, teamSel?.id, pairEdge?.key, taskSel?.id, taskSel?.kind, loopGroup?.id]);
  useEffect(() => {
    const subs = [
      events.on(EVT.ready, () => events.emit(EVT.data, latest.current)),
      events.on(EVT.select, (s) => {
        if (s?.mode === 'tasks') { setTaskSel(s.kind === 'none' ? null : s); return; }
        setLoopSel(s?.kind === 'loop' ? { members: s.members, title: s.title } : null);
        if (s?.kind === 'node') { setPair(null); setTeamSel({ id: s.id, name: s.name }); }
        else if (s?.kind === 'pair') { setTeamSel(null); setPair({ id: s.id, from: s.from, to: s.to }); }
        else { setPair(null); setTeamSel(null); }
      }),
      // The frame asks for a height of 16:9 of its width; using it exactly leaves no gap under the map.
      events.on(EVT.height, (h) => { if (h?.height > 0) setFrameHeight(Math.round(h.height)); }),
    ];
    return () => subs.forEach((p) => p.then((s) => s.unsubscribe()).catch(() => {}));
  }, []);

  if (!board && !message) return <Spinner label="Loading commitments" />;

  // ---------- quick counts (on the whole scope, not the filtered list) ----------
  const count = (f) => filterCommitments(all, f, board?.today).length;
  const quick = [
    { label: 'All', f: NO_FILTERS },
    { label: 'At risk or breached', f: { statuses: ['at_risk', 'breached'] } },
    { label: 'Awaiting confirmation', f: { statuses: ['proposed'] } },
    { label: 'Due within 7 days', f: { due: '7' } },
    { label: 'Overdue', f: { due: 'overdue' } },
    { label: 'High or critical urgency', f: { minUrgency: 'high' } },
    ...(loops.length ? [{ label: 'In a loop', f: { inLoop: true } }] : []),
    ...(board && all.some((c) => c.ownerId === board.me) ? [{ label: 'My promises', f: { owner: board.me } }] : []),
    ...(board && all.some((c) => c.capturedBy === board.me && c.ownerId !== board.me)
      ? [{ label: 'Promised to me', f: { recordedBy: board.me } }] : []),
    ...(all.some((c) => c.pendingChange) ? [{ label: 'Change waiting', f: { changePending: true } }] : []),
  ];
  const isQuick = (q) => JSON.stringify({ ...NO_FILTERS, ...q.f }) === JSON.stringify(filters);
  const setF = (k) => (v) => { setPair(null); setFilters((f) => ({ ...f, [k]: v })); };
  const nActive = activeFilterCount(filters);
  const hot = all.filter((c) => c.confirmation === 'confirmed' && c.lifecycle !== 'fulfilled' && isHot(c))
    .sort((a, b) => (b.urgency?.score ?? 0) - (a.urgency?.score ?? 0));
  const showProject = board?.scope.kind === 'global';

  // Opens the team map with the arrow between two teams selected (its promises are listed under the map).
  // Filters are cleared when they would hide that arrow.
  const showOnMap = (t) => {
    const id = `${teamKey(t.provider.name)}->${teamKey(t.recipient.name)}`;
    if (!map.edges.some((e) => e.key === id)) setFilters(NO_FILTERS);
    setTeamSel(null); setLoopSel(null); setPair({ id, from: t.provider.name, to: t.recipient.name });
    setMapMode('teams'); setTab(0);
  };
  // Opens the team map with a loop's frame selected (its promises are listed under the map).
  const showLoop = (lp) => {
    if (!lp.commitmentIds.every((id) => shown.some((c) => c.id === id))) setFilters(NO_FILTERS);
    setPair(null); setTeamSel(null); setLoopSel({ members: lp.keys, title: lp.title });
    setMapMode('teams'); setTab(0);
  };
  const confirm = (c) => run('confirmCommitment', { id: c.id }, () => `Confirmed: ${c.statement}. It is now scored and escalated when needed.`);
  const recheck = (c) => run('reevaluateCommitment', { id: c.id }, () => `Re-checked ${c.deliverableIssueKey} against Jira.`);
  const rowOpts = { showProject, busy, onConfirm: confirm, onReevaluate: recheck,
    onDetails: (c, t = 0) => setDetails({ c, tab: t }) };
  // Actions from the Details window: close it, run the resolver, show the result on the board.
  const detailsAction = (name, payload, done) => { setDetails(null); run(name, payload, done); };
  // Suggested promise -> New commitment form, prefilled; or dismiss it for good.
  const suggestionOpts = { busy,
    onCreate: (x) => setCreating({ fromSuggestion: true, deliverableIssueKey: x.deliverable, dependentIssueKeys: [x.waiting],
      providerTeam: x.providerTeam ?? '', recipientTeam: x.recipientTeam ?? '', statement: x.statement,
      committedDate: x.suggestedDate ?? '', ownerId: x.ownerId }),
    onDismiss: async (x) => { await run('dismissSuggestion', { id: x.id }, () => `${x.deliverable} → ${x.waiting} will not be suggested again.`); loadSuggestions(); },
  };
  const ackLoop = (lp, clear) => run('acknowledgeLoop', { id: lp.id, clear },
    () => (clear ? 'The loop is no longer marked as handled.' : 'Marked as handled by you. It stays listed until the loop is broken.'));
  // High and critical rows are highlighted wherever a commitments table appears.
  const table = (list, label) => (
    <DynamicTable head={commitmentHead(showProject)} rows={list.map((c) => commitmentRow(c, rowOpts))}
      rowsPerPage={15} label={label}
      highlightedRowIndex={list.map((c, i) => (isHot(c) ? i : -1)).filter((i) => i >= 0)}
      emptyView={<Text>No commitments match the current filters.</Text>} />
  );

  // What the always-visible table under the map lists: the promises of whatever is selected on it.
  const closeButton = (fn) => <Button spacing="compact" appearance="subtle" onClick={fn}>Close</Button>;
  let mapPanel = { heading: 'Promises', actions: null, list: [],
    empty: 'Select a box or an arrow on the map to list its promises here.' };
  const loopPanel = (heading, list, close) => ({
    heading, list, actions: closeButton(close),
    empty: 'No promises of this loop match the current filters.',
  });
  if (mapMode === 'tasks' && taskSel?.kind === 'loop') {
    mapPanel = loopPanel(`Circular dependency: ${taskSel.title}`, taskCommitments, () => setTaskSel(null));
  } else if (mapMode === 'teams' && loopGroup) {
    mapPanel = loopPanel(`Circular dependency: ${loopSel.title ?? loopGroup.title}`,
      shown.filter((c) => { const t = teamsOf(c);
        return loopGroup.members.includes(teamKey(t.provider.name)) && loopGroup.members.includes(teamKey(t.recipient.name)); }),
      () => setLoopSel(null));
  } else if (mapMode === 'tasks' && taskSel) {
    // A grey arrow is a Jira Blocks link with no promise behind it, so the team map cannot show
    // it (the team map only draws promises). Offer to record the missing promise, pre-filled
    // with both tasks and their teams.
    const isLink = taskSel.kind !== 'node';
    const teamOn = (k) => taskGraph?.nodes?.find((n) => n.id === k)?.team ?? '';
    mapPanel = {
      heading: isLink ? `${taskSel.from} blocks ${taskSel.to}` : `Promises on ${taskSel.id}`,
      actions: (
        <Inline space="space.100" alignBlock="center">
          {issueLink(isLink ? taskSel.from : taskSel.id)}
          {isLink && taskCommitments.length === 0 && (
            <Button spacing="compact" onClick={() => setCreating({ deliverableIssueKey: taskSel.from, dependentIssueKeys: [taskSel.to],
              providerTeam: teamOn(taskSel.from), recipientTeam: teamOn(taskSel.to) })}>Record a promise for this link</Button>
          )}
          {closeButton(() => setTaskSel(null))}
        </Inline>
      ),
      list: taskCommitments,
      empty: isLink
        ? 'This is a Jira Blocks link with no promise behind it, so it does not appear on the team map. Record a promise to track it.'
        : 'No promise between teams is recorded on this. Use New commitment to add one.',
    };
  } else if (mapMode === 'teams' && pairEdge) {
    mapPanel = {
      heading: `${pairEdge.from} → ${pairEdge.to}`,
      actions: (
        <ButtonGroup label="Pair actions">
          <Button spacing="compact" onClick={() => setCreating({ providerTeam: pairEdge.from, recipientTeam: pairEdge.to })}>
            Add a commitment between these teams
          </Button>
          {closeButton(() => setPair(null))}
        </ButtonGroup>
      ),
      list: pairCommitments,
      empty: 'No commitments between these teams match the current filters.',
    };
  } else if (mapMode === 'teams' && teamSel) {
    mapPanel = {
      heading: `Promises involving ${teamSel.name}`,
      actions: (
        <ButtonGroup label="Team actions">
          <Button spacing="compact" onClick={() => { setFilters((f) => ({ ...f, team: teamSel.name })); setTeamSel(null); }}>
            Show only this team everywhere
          </Button>
          {closeButton(() => setTeamSel(null))}
        </ButtonGroup>
      ),
      list: shown.filter((c) => { const t = teamsOf(c);
        return teamKey(t.provider.name) === teamSel.id || teamKey(t.recipient.name) === teamSel.id; }),
      empty: 'No commitments involving this team match the current filters.',
    };
  }

  return (
    <Stack space="space.200">
      <Inline spread="space-between" alignBlock="center" shouldWrap>
        <Heading as="h2">{title}</Heading>
        <ButtonGroup label="Board actions">
          <Button appearance="primary" iconBefore="add" isDisabled={busy || !board} onClick={() => setCreating({})}>New commitment</Button>
          <Button iconBefore="refresh" isDisabled={busy} onClick={() => run('reevaluateAll', undefined,
            (r) => `Re-evaluated ${r.count} commitment(s) against Jira${r.capped ? ' (first 100 only)' : ''}.`)}>Re-evaluate now</Button>
          {adminActions && board?.isAdmin && adminActions({ busy, run, runSteps })}
        </ButtonGroup>
      </Inline>
      {intro && <Text>{intro}</Text>}
      {/* Teamwork Graph: reads (owning team, linked code) and writes (promises searchable in Rovo) */}
      {board?.graph && (
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Lozenge appearance={board.graph.reading || board.graph.publishing ? 'success' : 'default'}>Teamwork Graph</Lozenge>
          <Text size="small">{graphStatusText(board.graph)}</Text>
          {board.graph.reading && (
            <Button spacing="compact" appearance="subtle" isDisabled={busy} onClick={() => run('checkDeliveryEvidence', undefined, evidenceSummary)}>
              Check delivery evidence
            </Button>
          )}
          {board.graph.publishing && board.isAdmin && (
            <Button spacing="compact" appearance="subtle" isDisabled={busy} onClick={() => run('syncGraph', undefined, (r) => r.message)}>
              Sync to Teamwork Graph
            </Button>
          )}
        </Inline>
      )}
      {message && (
        <SectionMessage appearance={message.type}
          actions={busy ? [] : [
            ...(message.confirmId ? [<SectionMessageAction key="confirm" onClick={() => run('confirmCommitment', { id: message.confirmId },
              () => 'Confirmed. It is now tracked, scored and escalated when needed.')}>Confirm now</SectionMessageAction>] : []),
            <SectionMessageAction key="dismiss" onClick={() => setMessage(null)}>Dismiss</SectionMessageAction>,
          ]}>
          <Text>{message.text}</Text>
        </SectionMessage>
      )}
      {busy && <Spinner size="small" label="Working" />}

      {board && all.length === 0 && (
        <EmptyState header="No commitments yet"
          description="Create one with New commitment, ask the Covenant agent in Rovo to capture one from a Jira comment, or load the demo data from a project's Covenant page." />
      )}
      {/* With nothing recorded yet, Jira's own Blocks links are the quickest way to start. */}
      {board && all.length === 0 && suggestions?.length > 0 && (
        <Stack space="space.100">
          <Heading as="h3">{`Start from Jira: ${suggestions.length} hand-off(s) between people or teams`}</Heading>
          <DynamicTable head={suggestionHead} label="Suggested promises" rowsPerPage={10}
            rows={suggestions.map((sg) => suggestionRow(sg, suggestionOpts))} />
        </Stack>
      )}

      {board && all.length > 0 && (
        <Stack space="space.200">
          {/* Needs attention: high and critical commitments, whatever the filters say */}
          {(hot.length > 0 || loops.length > 0 || toDecide.length > 0 || toConfirm.length > 0 || overloaded.length > 0) && (
            <SectionMessage appearance={hot.some((c) => c.urgency.level === 'critical') ? 'error' : 'warning'}
              title={`Needs attention: ${[hot.length ? `${hot.length} high or critical commitment(s)` : '',
                loops.length ? `${loops.length} circular dependenc${loops.length === 1 ? 'y' : 'ies'}` : '',
                toDecide.length ? `${toDecide.length} change(s) for you to answer` : '',
                toConfirm.length ? `${toConfirm.length} promise(s) for you to confirm` : '',
                overloaded.length ? `${overloaded.length} overloaded team(s)` : ''].filter(Boolean).join(', ')}`}>
              <Stack space="space.100">
                {toDecide.map((c) => (
                  <Inline key={`chg-${c.id}`} space="space.100" alignBlock="center" shouldWrap>
                    <Lozenge appearance="new">Change proposed</Lozenge>
                    {issueLink(c.deliverableIssueKey)}
                    <Text>{`${teamsOf(c).provider.name} → ${teamsOf(c).recipient.name}: ${describeChange(c.pendingChange)}`}</Text>
                    <Button spacing="compact" appearance="primary" isDisabled={busy} onClick={() => setDetails({ c, tab: 1 })}>Review</Button>
                  </Inline>
                ))}
                {toConfirm.map((c) => (
                  <Inline key={`cnf-${c.id}`} space="space.100" alignBlock="center" shouldWrap>
                    <Lozenge appearance="new">Awaiting your confirmation</Lozenge>
                    {issueLink(c.deliverableIssueKey)}
                    <Text>{`${teamsOf(c).provider.name} → ${teamsOf(c).recipient.name}, due ${c.committedDate}: ${c.statement}`}</Text>
                    <Button spacing="compact" appearance="primary" isDisabled={busy}
                      onClick={() => run('confirmCommitment', { id: c.id }, () => 'Confirmed. It is now tracked, scored and escalated when needed.')}>
                      Confirm
                    </Button>
                  </Inline>
                ))}
                {loops.map((lp) => {
                  const ack = board.loopAcks?.[lp.id];
                  return (
                    <Stack key={lp.id} space="space.050">
                      <Inline space="space.100" alignBlock="center" shouldWrap>
                        <Lozenge appearance="moved">⟲ Circular</Lozenge>
                        <Text>{`${lp.title}: ${lp.commitmentIds.length} promise(s) wait on each other, so none of these teams can finish first.`}</Text>
                        <Button spacing="compact" appearance="subtle" onClick={() => showLoop(lp)}>Show on map</Button>
                        {ack
                          ? <Button spacing="compact" appearance="subtle" isDisabled={busy} onClick={() => ackLoop(lp, true)}>Not handled</Button>
                          : <Button spacing="compact" appearance="subtle" isDisabled={busy} onClick={() => ackLoop(lp, false)}>I am handling it</Button>}
                      </Inline>
                      {lp.wayOut && <Text size="small">{lp.wayOut.text}</Text>}
                      {ack && (
                        <Inline space="space.050" alignBlock="center">
                          <Text size="small">{`Being handled since ${String(ack.at).slice(0, 10)} by`}</Text>
                          <User accountId={ack.by} />
                        </Inline>
                      )}
                    </Stack>
                  );
                })}
                {overloaded.map((o) => (
                  <Inline key={`ov-${o.team}`} space="space.100" alignBlock="center" shouldWrap>
                    <Lozenge appearance="removed">Overloaded</Lozenge>
                    <Text>{`${o.team} owes ${o.dueSoon} promise(s) due within 14 days, ${o.troubled} of them at risk or breached. Move one to someone else, or agree a new date before it slips too.`}</Text>
                    <Button spacing="compact" appearance="subtle" onClick={() => { setPair(null); setFilters({ ...NO_FILTERS, team: o.team }); setTab(1); }}>
                      Show its promises
                    </Button>
                  </Inline>
                ))}
                {hot.slice(0, 5).map((c) => {
                  const t = teamsOf(c);
                  return (
                    <Inline key={c.id} space="space.100" alignBlock="center" shouldWrap>
                      <UrgencyLozenge u={c.urgency} />
                      {issueLink(c.deliverableIssueKey)}
                      <Text>{`${t.provider.name} → ${t.recipient.name}, due ${c.committedDate}: ${reasonsOf(c).slice(0, 3).join(' · ')}`}</Text>
                      <Button spacing="compact" appearance="subtle" onClick={() => showOnMap(t)}>Show on map</Button>
                    </Inline>
                  );
                })}
                {hot.length > 0 && (
                  <Inline space="space.100">
                    <Button spacing="compact" onClick={() => { setPair(null); setFilters({ ...NO_FILTERS, minUrgency: 'high' }); setTab(1); }}>
                      {`Show all ${hot.length}`}
                    </Button>
                  </Inline>
                )}
              </Stack>
            </SectionMessage>
          )}

          {/* quick filters, plus a toggle for the detailed filter bar */}
          <Inline space="space.100" shouldWrap alignBlock="center">
            {quick.map((q) => (
              <Button key={q.label} spacing="compact" isSelected={isQuick(q)}
                onClick={() => { setPair(null); setFilters({ ...NO_FILTERS, ...q.f }); }}>
                {`${q.label} · ${count(q.f)}`}
              </Button>
            ))}
            <Button spacing="compact" appearance="subtle" iconBefore="filter" isSelected={showFilters}
              onClick={() => setShowFilters(!showFilters)}>
              {`${showFilters ? 'Hide filters' : 'Filters'}${nActive ? ` (${nActive} on)` : ''}`}
            </Button>
            {!showFilters && nActive > 0 && (
              <Button spacing="compact" appearance="subtle" onClick={() => { setPair(null); setFilters(NO_FILTERS); }}>Clear</Button>
            )}
          </Inline>

          {/* detailed filter bar, folded away until asked for */}
          {showFilters && (
          <Inline space="space.150" shouldWrap alignBlock="end">
            <Stack space="space.050">
              <Label labelFor="f-search">Search</Label>
              <Textfield id="f-search" width={220} value={filters.search} placeholder="Text, issue key or team"
                onChange={(e) => setF('search')(e.target.value)} />
            </Stack>
            <Stack space="space.050">
              <Label labelFor="f-team">Team</Label>
              <Select id="f-team" isClearable placeholder="Any team" options={teamNames.map((t) => opt(t, t))}
                value={filters.team ? opt(filters.team, filters.team) : null} onChange={(o) => setF('team')(o?.value ?? null)} />
            </Stack>
            <Stack space="space.050">
              <Label labelFor="f-status">Status</Label>
              <Select id="f-status" isMulti isClearable placeholder="Any status" options={STATUS_OPTIONS}
                value={STATUS_OPTIONS.filter((o) => filters.statuses.includes(o.value))}
                onChange={(os) => setF('statuses')((os ?? []).map((o) => o.value))} />
            </Stack>
            <Stack space="space.050">
              <Label labelFor="f-urgency">Urgency</Label>
              <Select id="f-urgency" isClearable placeholder="Any" options={URGENCY_OPTIONS}
                value={URGENCY_OPTIONS.find((o) => o.value === filters.minUrgency) ?? null}
                onChange={(o) => setF('minUrgency')(o?.value ?? null)} />
            </Stack>
            <Stack space="space.050">
              <Label labelFor="f-due">Due</Label>
              <Select id="f-due" isClearable placeholder="Any date" options={DUE_OPTIONS}
                value={DUE_OPTIONS.find((o) => o.value === filters.due) ?? null} onChange={(o) => setF('due')(o?.value ?? null)} />
            </Stack>
            {showProject && board.projects.length > 1 && (
              <Stack space="space.050">
                <Label labelFor="f-project">Project</Label>
                <Select id="f-project" isClearable placeholder="All projects" options={board.projects.map((p) => opt(p, p))}
                  value={filters.project ? opt(filters.project, filters.project) : null} onChange={(o) => setF('project')(o?.value ?? null)} />
              </Stack>
            )}
            <Stack space="space.050">
              <Label labelFor="f-proposed">Show proposals</Label>
              <Toggle id="f-proposed" isChecked={filters.includeProposed}
                onChange={() => setF('includeProposed')(!filters.includeProposed)} />
            </Stack>
            <Button appearance="subtle" isDisabled={!nActive} onClick={() => { setPair(null); setFilters(NO_FILTERS); }}>
              {nActive ? `Clear filters (${nActive})` : 'No filters'}
            </Button>
          </Inline>
          )}

          <Text>
            {`Showing ${shown.length} of ${all.length} commitment(s) between ${map.teams.length} team(s).`}
            {board.hidden ? ` ${board.hidden} hidden because you cannot view their source.` : ''}
            {board.truncated ? ' Only the first 500 commitments are loaded.' : ''}
          </Text>

          <Tabs id="covenant-board" selected={tab} onChange={setTab}>
            <TabList>
              <Tab>Map</Tab>
              <Tab>{`Commitments (${shown.length})`}</Tab>
              <Tab>{`Team pairs (${map.edges.length})`}</Tab>
              <Tab>{`Teams (${map.teams.length})`}</Tab>
              <Tab>{`Chains (${map.chains.length})`}</Tab>
              <Tab>{suggestions ? `Suggestions (${suggestions.length})` : 'Suggestions'}</Tab>
            </TabList>

            <TabPanel>
              <Box xcss={FULL_WIDTH}>
              <Stack space="space.150">
                <Inline space="space.100" alignBlock="center" shouldWrap>
                  <ButtonGroup label="Map view">
                    <Button isSelected={mapMode === 'teams'} onClick={() => setMapMode('teams')}>Team map</Button>
                    <Button isSelected={mapMode === 'tasks'} onClick={() => setMapMode('tasks')}>Task map</Button>
                  </ButtonGroup>
                  <Text size="small">{mapMode === 'tasks'
                    ? 'Jira tasks behind the promises on screen, and how they block each other. Legend: top right of the map.'
                    : 'Teams, and the promises between them; arrows run from the team that promised to the team waiting. Legend: top right of the map.'}</Text>
                </Inline>
                {mapMode === 'tasks' && !taskGraph && <Spinner size="small" label="Loading tasks from Jira" />}
                {/* Height comes from the frame (16:9 of the page width, 360 to 720 px), so the map fills
                    the Frame exactly. The legend is a popup inside the map ("Legend" button). */}
                <Frame resource="depgraph" width="100%" height={`${frameHeight}px`} />
                {/* The promises table is always shown (it keeps the page width steady); it is empty until
                    something is selected on the map. */}
                <Stack space="space.100">
                  <Inline spread="space-between" alignBlock="center" shouldWrap>
                    <Heading as="h3">{mapPanel.heading}</Heading>
                    {mapPanel.actions}
                  </Inline>
                  <DynamicTable head={commitmentHead(showProject)} rows={mapPanel.list.map((c) => commitmentRow(c, rowOpts))}
                    rowsPerPage={15} label={mapPanel.heading}
                    highlightedRowIndex={mapPanel.list.map((c, i) => (isHot(c) ? i : -1)).filter((i) => i >= 0)}
                    emptyView={<Text>{mapPanel.empty}</Text>} />
                </Stack>
              </Stack>
              </Box>
            </TabPanel>

            <TabPanel>
              <Box xcss={FULL_WIDTH}>
              <Stack space="space.100">
                <Text>Most urgent first. Confirm proposals you own (or administer), or re-check one against Jira now.</Text>
                {table(shown, 'Commitments')}
              </Stack>
              </Box>
            </TabPanel>

            <TabPanel>
              <Box xcss={FULL_WIDTH}>
              <Stack space="space.200">
                {map.edges.length > 0 && (
                  <HorizontalStackBarChart title="Commitments between teams" subtitle="Provider → waiting team, by status"
                    data={chartData(map.edges)} xAccessor="pair" yAccessor="count" colorAccessor="status"
                    height={Math.max(200, Math.min(15, map.edges.length) * 48 + 120)} />
                )}
                <DynamicTable head={edgeHead} rows={map.edges.map(edgeRow)} rowsPerPage={20} label="Commitments between teams"
                  emptyView={<Text>No team pairs match the current filters.</Text>} />
              </Stack>
              </Box>
            </TabPanel>

            <TabPanel>
              <Box xcss={FULL_WIDTH}>
              <DynamicTable head={teamHead} rows={map.teams.map((t) => teamRow(t, (name) => { setPair(null); setFilters((f) => ({ ...f, team: name })); setTab(0); }))}
                rowsPerPage={20} label="Commitments per team" emptyView={<Text>No teams match the current filters.</Text>} />
              </Box>
            </TabPanel>

            <TabPanel>
              <Box xcss={FULL_WIDTH}>
              <Stack space="space.100">
                <Text>A promise depends on another when the other team's deliverable blocks it in Jira. If the upstream promise slips, the downstream one is at risk too.</Text>
                <DynamicTable head={chainHead} rows={map.chains.map(chainRow)} rowsPerPage={20} label="Commitment chains"
                  emptyView={<Text>No commitment depends on another one in this view.</Text>} />
              </Stack>
              </Box>
            </TabPanel>

            <TabPanel>
              <Box xcss={FULL_WIDTH}>
              <Stack space="space.100">
                <Text>Hand-offs Jira already knows about: an issue of one team blocks an issue of another team (or another person, or project), and no promise covers that link yet. Record a promise so both sides agree on a date, or mark it as not a promise.</Text>
                {!suggestions ? <Spinner size="small" label="Looking for Blocks links in Jira" /> : (
                  <DynamicTable head={suggestionHead} label="Suggested promises" rowsPerPage={15}
                    rows={suggestions.map((sg) => suggestionRow(sg, suggestionOpts))}
                    emptyView={<Text>No uncovered hand-offs: every Blocks link between teams in scope has a promise, or was dismissed.</Text>} />
                )}
              </Stack>
              </Box>
            </TabPanel>
          </Tabs>
        </Stack>
      )}

      {details && board && (
        <Details c={details.c} all={all} initialTab={details.tab} onClose={() => setDetails(null)} onAction={detailsAction}
          onPreview={(p) => invoke('previewChange', p)} />
      )}

      {creating && board && (
        <NewCommitment board={board} preset={creating} onClose={() => setCreating(null)}
          onCreated={async (r) => {
            setCreating(null);
            loadSuggestions();   // a suggestion that became a promise drops off the list
            // Offer to confirm straight away when this person may (owner or project admin).
            setMessage({ type: 'success', text: r.message, confirmId: r.canConfirm ? r.id : null });
            await load();
          }} />
      )}
    </Stack>
  );
};

// One line on how Covenant uses Teamwork Graph on this site.
const graphStatusText = (g) => [
  g.reading ? 'Reads the owning team and linked branches, commits and builds of each deliverable.'
    : 'Reading is not set up (persisted query keys missing).',
  g.publishing ? 'Promises are published to the graph, so Rovo Search and Chat can find them.'
    : 'Publishing is off: a site admin can connect Covenant in Atlassian Administration → Apps → Connected apps.',
].join(' ');

// Result of "Check delivery evidence", in one sentence.
const evidenceSummary = (r) => {
  if (!r.configured) return r.note ?? 'Teamwork Graph is not set up for this app.';
  if (!r.checked) return r.note ?? 'Nothing to check.';
  const flagged = (r.rows ?? []).filter((x) => x.flags.length);
  return `Checked ${r.checked} promise(s) due soon in Teamwork Graph${r.skipped ? ` (${r.skipped} more not checked)` : ''}. `
    + (flagged.length ? `${flagged.length} need a look: ${flagged.map((x) => `${x.deliverableIssueKey} (${x.flags.join('; ')})`).join(', ')}.`
      : 'Every one has linked code activity and the expected owning team.')
    + (r.errors?.length ? ` Some lookups failed: ${r.errors.join('; ')}.` : '');
};
