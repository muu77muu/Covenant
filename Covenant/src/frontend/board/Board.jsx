import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Button, ButtonGroup, DynamicTable, EmptyState, Frame, Heading, HorizontalStackBarChart, Inline, Label,
  SectionMessage, Select, Spinner, Stack, Tab, TabList, TabPanel, Tabs, Text, Textfield, Toggle,
} from '@forge/react';
import { events, invoke } from '@forge/bridge';
import { buildTeamMap, filterCommitments, activeFilterCount, NO_FILTERS, teamKey, teamsOf } from '../../engine/teams.js';
import { graphModel, layoutGraph, taskModel } from '../../engine/graphLayout.js';
import {
  STATUS, STATUS_ORDER, UrgencyLozenge, isHot, issueLink, reasonsOf, commitmentHead, commitmentRow, edgeHead, edgeRow, teamHead, teamRow,
  chainHead, chainRow, chartData,
} from './parts.jsx';
import { NewCommitment } from './NewCommitment.jsx';

// The operator board shown on both Covenant pages:
//   project page (scope = one project) and global page "Covenant team dependencies" (every project).
// Filters apply to every tab, including the map.

// Must match resources/depgraph/src/main.js.
const EVT = { ready: 'covenant:map-ready', data: 'covenant:map-data', select: 'covenant:map-select' };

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
  const [tab, setTab] = useState(0);
  const [creating, setCreating] = useState(null);   // null, or preset values for the form
  const [mapMode, setMapMode] = useState('teams');   // 'teams' | 'tasks': both maps share the one Frame
  const [tasks, setTasks] = useState(null);         // Jira tasks for the task map (getTaskGraph)
  const [taskSel, setTaskSel] = useState(null);     // task or link selected on the task map

  const load = async () => {
    try {
      const r = await invoke('getBoard');
      if (r?.error) setMessage({ type: 'error', text: r.error }); else setBoard(r);
    } catch (e) { setMessage({ type: 'error', text: String(e) }); }
  };
  useEffect(() => { load(); }, []);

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
  const taskCommitments = taskSel ? shown.filter((c) => (taskSel.kind === 'node'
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
  const selection = mapMode === 'tasks' ? (taskSel ?? { kind: 'none' })
    : teamSel ? { kind: 'node', id: teamSel.id }
      : pairEdge ? { kind: 'pair', id: pairEdge.key, from: pairEdge.from, to: pairEdge.to } : { kind: 'none' };
  latest.current = { mode: mapMode, graph, selected: selection };
  useEffect(() => { events.emit(EVT.data, latest.current); }, [graph, mapMode, teamSel?.id, pairEdge?.key, taskSel?.id]);
  useEffect(() => {
    const subs = [
      events.on(EVT.ready, () => events.emit(EVT.data, latest.current)),
      events.on(EVT.select, (s) => {
        if (s?.mode === 'tasks') { setTaskSel(s.kind === 'none' ? null : s); return; }
        if (s?.kind === 'node') { setPair(null); setTeamSel({ id: s.id, name: s.name }); }
        else if (s?.kind === 'pair') { setTeamSel(null); setPair({ id: s.id, from: s.from, to: s.to }); }
        else { setPair(null); setTeamSel(null); }
      }),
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
  ];
  const isQuick = (q) => JSON.stringify({ ...NO_FILTERS, ...q.f }) === JSON.stringify(filters);
  const setF = (k) => (v) => { setPair(null); setFilters((f) => ({ ...f, [k]: v })); };
  const nActive = activeFilterCount(filters);
  const hot = all.filter((c) => c.confirmation === 'confirmed' && c.lifecycle !== 'fulfilled' && isHot(c))
    .sort((a, b) => (b.urgency?.score ?? 0) - (a.urgency?.score ?? 0));
  const showProject = board?.scope.kind === 'global';

  const confirm = (c) => run('confirmCommitment', { id: c.id }, () => `Confirmed: ${c.statement}. It is now scored and escalated when needed.`);
  const recheck = (c) => run('reevaluateCommitment', { id: c.id }, () => `Re-checked ${c.deliverableIssueKey} against Jira.`);
  const rowOpts = { showProject, busy, onConfirm: confirm, onReevaluate: recheck };
  // High and critical rows are highlighted wherever a commitments table appears.
  const table = (list, label) => (
    <DynamicTable head={commitmentHead(showProject)} rows={list.map((c) => commitmentRow(c, rowOpts))}
      rowsPerPage={15} label={label}
      highlightedRowIndex={list.map((c, i) => (isHot(c) ? i : -1)).filter((i) => i >= 0)}
      emptyView={<Text>No commitments match the current filters.</Text>} />
  );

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
      {message && <SectionMessage appearance={message.type}><Text>{message.text}</Text></SectionMessage>}
      {busy && <Spinner size="small" label="Working" />}

      {board && all.length === 0 && (
        <EmptyState header="No commitments yet"
          description="Create one with New commitment, ask the Covenant agent in Rovo to capture one from a Jira comment, or load the demo data from a project's Covenant page." />
      )}

      {board && all.length > 0 && (
        <Stack space="space.200">
          {/* Needs attention: high and critical commitments, whatever the filters say */}
          {hot.length > 0 && (
            <SectionMessage appearance={hot.some((c) => c.urgency.level === 'critical') ? 'error' : 'warning'}
              title={`Needs attention: ${hot.length} high or critical commitment(s)`}>
              <Stack space="space.100">
                {hot.slice(0, 5).map((c) => {
                  const t = teamsOf(c);
                  return (
                    <Inline key={c.id} space="space.100" alignBlock="center" shouldWrap>
                      <UrgencyLozenge u={c.urgency} />
                      {issueLink(c.deliverableIssueKey)}
                      <Text>{`${t.provider.name} → ${t.recipient.name}, due ${c.committedDate}: ${reasonsOf(c).slice(0, 3).join(' · ')}`}</Text>
                    </Inline>
                  );
                })}
                <Inline space="space.100">
                  <Button spacing="compact" onClick={() => { setPair(null); setFilters({ ...NO_FILTERS, minUrgency: 'high' }); setTab(1); }}>
                    {`Show all ${hot.length}`}
                  </Button>
                </Inline>
              </Stack>
            </SectionMessage>
          )}

          {/* quick filters */}
          <Inline space="space.100" shouldWrap>
            {quick.map((q) => (
              <Button key={q.label} spacing="compact" isSelected={isQuick(q)}
                onClick={() => { setPair(null); setFilters({ ...NO_FILTERS, ...q.f }); }}>
                {`${q.label} · ${count(q.f)}`}
              </Button>
            ))}
          </Inline>

          {/* filter bar */}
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
            </TabList>

            <TabPanel>
              <Stack space="space.150">
                <Inline space="space.100" alignBlock="center" shouldWrap>
                  <ButtonGroup label="Map view">
                    <Button isSelected={mapMode === 'teams'} onClick={() => setMapMode('teams')}>Team map</Button>
                    <Button isSelected={mapMode === 'tasks'} onClick={() => setMapMode('tasks')}>Task map</Button>
                  </ButtonGroup>
                  <Text size="small">{mapMode === 'tasks'
                    ? 'Jira tasks behind the promises on screen, and how they block each other. Click to highlight; click again or on empty space to clear.'
                    : 'Teams, and the promises between them. Click to highlight; click again or on empty space to clear.'}</Text>
                </Inline>
                {mapMode === 'tasks' && !taskGraph && <Spinner size="small" label="Loading tasks from Jira" />}
                <Frame resource="depgraph" width="100%" height="620px" />
                {mapMode === 'tasks' && taskSel && (
                  <Stack space="space.100">
                    <Inline spread="space-between" alignBlock="center">
                      <Heading as="h3">{taskSel.kind === 'node' ? `Promises on ${taskSel.id}` : `${taskSel.from} blocks ${taskSel.to}`}</Heading>
                      <Inline space="space.100">
                        {issueLink(taskSel.kind === 'node' ? taskSel.id : taskSel.from)}
                        <Button spacing="compact" appearance="subtle" onClick={() => setTaskSel(null)}>Close</Button>
                      </Inline>
                    </Inline>
                    {taskCommitments.length ? table(taskCommitments, 'Promises on this task')
                      : <Text>No promise between teams is recorded on this. Use New commitment to add one.</Text>}
                  </Stack>
                )}
                {mapMode === 'teams' && pairEdge && (
                  <Stack space="space.100">
                    <Inline spread="space-between" alignBlock="center">
                      <Heading as="h3">{`${pairEdge.from} → ${pairEdge.to}`}</Heading>
                      <ButtonGroup label="Pair actions">
                        <Button spacing="compact" onClick={() => setCreating({ providerTeam: pairEdge.from, recipientTeam: pairEdge.to })}>
                          Add a commitment between these teams
                        </Button>
                        <Button spacing="compact" appearance="subtle" onClick={() => setPair(null)}>Close</Button>
                      </ButtonGroup>
                    </Inline>
                    {table(pairCommitments, `Commitments from ${pairEdge.from} to ${pairEdge.to}`)}
                  </Stack>
                )}
                {mapMode === 'teams' && !pairEdge && teamSel && (
                  <Stack space="space.100">
                    <Inline spread="space-between" alignBlock="center">
                      <Heading as="h3">{`Promises involving ${teamSel.name}`}</Heading>
                      <ButtonGroup label="Team actions">
                        <Button spacing="compact" onClick={() => { setFilters((f) => ({ ...f, team: teamSel.name })); setTeamSel(null); }}>
                          Show only this team everywhere
                        </Button>
                        <Button spacing="compact" appearance="subtle" onClick={() => setTeamSel(null)}>Close</Button>
                      </ButtonGroup>
                    </Inline>
                    {table(shown.filter((c) => { const t = teamsOf(c);
                      return teamKey(t.provider.name) === teamSel.id || teamKey(t.recipient.name) === teamSel.id; }),
                    `Promises involving ${teamSel.name}`)}
                  </Stack>
                )}
              </Stack>
            </TabPanel>

            <TabPanel>
              <Stack space="space.100">
                <Text>Most urgent first. Confirm proposals you own (or administer), or re-check one against Jira now.</Text>
                {table(shown, 'Commitments')}
              </Stack>
            </TabPanel>

            <TabPanel>
              <Stack space="space.200">
                {map.edges.length > 0 && (
                  <HorizontalStackBarChart title="Commitments between teams" subtitle="Provider → waiting team, by status"
                    data={chartData(map.edges)} xAccessor="pair" yAccessor="count" colorAccessor="status"
                    height={Math.max(200, Math.min(15, map.edges.length) * 48 + 120)} />
                )}
                <DynamicTable head={edgeHead} rows={map.edges.map(edgeRow)} rowsPerPage={20} label="Commitments between teams"
                  emptyView={<Text>No team pairs match the current filters.</Text>} />
              </Stack>
            </TabPanel>

            <TabPanel>
              <DynamicTable head={teamHead} rows={map.teams.map((t) => teamRow(t, (name) => { setPair(null); setFilters((f) => ({ ...f, team: name })); setTab(0); }))}
                rowsPerPage={20} label="Commitments per team" emptyView={<Text>No teams match the current filters.</Text>} />
            </TabPanel>

            <TabPanel>
              <Stack space="space.100">
                <Text>A promise depends on another when the other team's deliverable blocks it in Jira. If the upstream promise slips, the downstream one is at risk too.</Text>
                <DynamicTable head={chainHead} rows={map.chains.map(chainRow)} rowsPerPage={20} label="Commitment chains"
                  emptyView={<Text>No commitment depends on another one in this view.</Text>} />
              </Stack>
            </TabPanel>
          </Tabs>
        </Stack>
      )}

      {creating && board && (
        <NewCommitment board={board} preset={creating} onClose={() => setCreating(null)}
          onCreated={async (r) => { setCreating(null); setMessage({ type: 'success', text: r.message }); await load(); }} />
      )}
    </Stack>
  );
};

