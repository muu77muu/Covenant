import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Box, Button, ButtonGroup, DynamicTable, Icon, User, UserPicker, Lozenge, EmptyState, Frame, Heading, HorizontalStackBarChart, Inline, Label,
  Modal, ModalBody, ModalFooter, ModalHeader, ModalTitle, ModalTransition, Popup,
  SectionMessage, SectionMessageAction, Select, Spinner, Stack, Strong, Tab, TabList, TabPanel, Tabs, Text, Textfield, Toggle,
  xcss,
} from '@forge/react';
import { events, invoke } from '@forge/bridge';
import {
  buildTeamMap, chainsOf, filterCommitments, activeFilterCount, NO_FILTERS, teamKey, teamLoops, teamsOf, loopWayOut, overloadedTeams,
} from '../../engine/teams.js';
import { describeChange } from '../../engine/history.js';
import { PREVIEW_ID, graphModel, layoutGraph, taskModel } from '../../engine/graphLayout.js';
import {
  DIRECTION, STATUS, STATUS_ORDER, UrgencyLozenge, isHot, issueLink, reasonsOf, commitmentHead, commitmentRow, edgeHead, edgeRow, teamHead, teamRow,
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
// Needs attention: a tinted block with no title, red when any promise in it is critical, yellow
// otherwise, so its weight shows before anything is read. (A Box, not a SectionMessage: that one
// adds its own icon, and every group heading here already has one.) Its groups are split by a
// full-width grey line, drawn above every group but the first.
const ATTENTION_BASE = { width: '100%', padding: 'space.200', borderRadius: 'border.radius' };
const ATTENTION_CRITICAL = xcss({ ...ATTENTION_BASE, backgroundColor: 'color.background.danger' });
const ATTENTION_WARNING = xcss({ ...ATTENTION_BASE, backgroundColor: 'color.background.warning' });
const ATTENTION_DIVIDER = xcss({ width: '100%', height: '1px', backgroundColor: 'color.background.accent.gray.subtle' });

const opt = (value, label) => ({ value, label });
const URGENCY_OPTIONS = [opt('critical', 'Critical only'), opt('high', 'High or above'), opt('medium', 'Medium or above'), opt('low', 'Any score')];
const DUE_OPTIONS = [opt('overdue', 'Overdue'), opt('7', 'Due within 7 days'), opt('14', 'Due within 14 days'), opt('30', 'Due within 30 days')];
const STATUS_OPTIONS = STATUS_ORDER.map((s) => opt(s, STATUS[s].label));

// adminActions: ({ run, runSteps }) => [{ key, label, onClick, confirm?: { title, text, label } }], shown to
// project admins in the "More" menu. An item with `confirm` asks first (used for destructive ones).
// The page title comes from Jira (the module's title), so the board does not repeat it.
export const Board = ({ adminActions }) => {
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
  const [archived, setArchived] = useState(null);   // More → Archived promises: null (closed) | { loading } | { list }
  const [details, setDetails] = useState(null);     // { c, tab }: the Details window for one commitment
  const [suggestions, setSuggestions] = useState(null); // getSuggestions: Jira Blocks links no promise covers yet
  const [suggestionError, setSuggestionError] = useState(null);   // why they could not be loaded
  const [dismissed, setDismissed] = useState([]);   // Blocks links marked "Not a promise" ("A-1>A-2")
  const [moreOpen, setMoreOpen] = useState(false);  // the header's "More" menu
  const [preview, setPreview] = useState(null);     // a suggestion drawn on the maps before recording it
  const [previewFrom, setPreviewFrom] = useState('suggestions');   // where "Back" returns: 'suggestions' tab or the 'gaps' list
  const [showHidden, setShowHidden] = useState(false); // explain the promises hidden from this person
  const [confirming, setConfirming] = useState(null); // a menu item waiting for "are you sure?"
  const [filtersOpen, setFiltersOpen] = useState(false); // the "Filters" disclosure above the tabs

  const load = async () => {
    try {
      const r = await invoke('getBoard');
      if (r?.error) setMessage({ type: 'error', text: r.error }); else setBoard(r);
    } catch (e) { setMessage({ type: 'error', text: String(e) }); }
  };
  useEffect(() => { load(); }, []);
  // A failure is shown (not turned into "0"), so an empty list always means there are none.
  const loadSuggestions = () => invoke('getSuggestions')
    .then((r) => { setSuggestionError(r?.error ?? null); setSuggestions(r?.error ? [] : r.suggestions ?? []); setDismissed(r?.dismissed ?? []); })
    .catch((e) => { setSuggestionError(String(e?.message ?? e)); setSuggestions([]); });
  useEffect(() => { loadSuggestions(); }, []);

  const run = async (name, payload, done) => {
    setBusy(true); setMessage(null);
    try {
      const r = await invoke(name, payload);
      setMessage(r?.error ? { type: 'error', text: r.error } : { type: 'success', text: done(r) });
      await load();
      loadSuggestions();   // Blocks links may have been added or removed (demo data, records)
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
      loadSuggestions();
      // After loading the demo, show its map straight away: the team map, nothing selected.
      if (name === 'seedDemo') { setTab(0); setMapMode('teams'); setTasks(null); setPair(null); setTeamSel(null); setLoopSel(null); setTaskSel(null); }
    } catch (e) { setMessage({ type: 'error', text: String(e) }); }
    setBusy(false);
  };

  // ---------- derived data ----------
  const all = board?.commitments ?? [];
  const shown = useMemo(() => filterCommitments(all, filters, board?.today), [all, filters, board?.today]);
  const map = useMemo(() => buildTeamMap(shown), [shown]);
  // While a suggestion is previewed, the team map draws it as one extra (blue dashed) promise.
  const previewC = useMemo(() => (preview ? {
    id: PREVIEW_ID, confirmation: 'proposed', lifecycle: 'open', urgency: null,
    providerTeam: preview.providerTeam ?? preview.ownerName ?? 'Unknown team', recipientTeam: preview.recipientTeam ?? 'Unknown team',
    deliverableIssueKey: preview.deliverable, dependentIssueKeys: [preview.waiting], statement: preview.statement,
    committedDate: preview.suggestedDate,
  } : null), [preview]);
  const teamGraph = useMemo(() => layoutGraph(graphModel(previewC ? [...shown, previewC] : shown)), [shown, previewC]);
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
  // While "Blocks without a promise" is selected, the tasks of every uncovered link are added, so each
  // one in the list has its magenta arrow on the map (most have no promise, so no box otherwise).
  const gapMode = taskSel?.kind === 'gaps';
  const taskKeys = useMemo(() => [...new Set([...shown.flatMap((c) => [c.deliverableIssueKey, ...(c.dependentIssueKeys ?? []),
    ...(c.impact ?? []).map((i) => i.issueKey)]),
    ...(gapMode ? (suggestions ?? []).flatMap((x) => [x.deliverable, x.waiting]) : []),
    ...(preview ? [preview.deliverable, preview.waiting] : [])])].sort(), [shown, gapMode, suggestions, preview]);
  useEffect(() => {
    if (mapMode !== 'tasks' || !taskKeys.length) return;
    let live = true;
    invoke('getTaskGraph', { keys: taskKeys }).then((r) => { if (live) setTasks(r?.error ? { tasks: {} } : r); });
    return () => { live = false; };
  }, [mapMode, taskKeys.join(',')]);
  // A previewed suggestion is drawn on the task map too: its Blocks link turns from magenta (no
  // promise) to blue dashed (the promise it would record).
  // Every active promise is the context, so a filter never makes a promised link look unpromised.
  const taskGraph = useMemo(() => (tasks ? layoutGraph(taskModel(previewC ? [...shown, previewC] : shown, Object.fromEntries(
    Object.entries(tasks.tasks).filter(([k]) => taskKeys.includes(k))), board?.today,
    { context: previewC ? [...all, previewC] : all, dismissed })) : null), [tasks, shown, all, previewC, dismissed, taskKeys.join(',')]);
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
  const previewKey = previewC ? `${teamKey(previewC.providerTeam)}->${teamKey(previewC.recipientTeam)}` : null;
  // While previewing, the link (task map) or the pair of teams (team map) is selected, so the arrow
  // and the two boxes it joins are highlighted and everything else is dimmed.
  const previewTaskKey = previewC ? `${previewC.deliverableIssueKey}->${previewC.dependentIssueKeys[0]}` : null;
  const selection = mapMode === 'tasks' ? (previewTaskKey ? { kind: 'pair', id: previewTaskKey } : taskSel ?? { kind: 'none' })
    : previewKey ? { kind: 'pair', id: previewKey }
    : loopGroup ? { kind: 'loop', id: loopGroup.id, members: loopGroup.members }
    : teamSel ? { kind: 'node', id: teamSel.id }
      : pairEdge ? { kind: 'pair', id: pairEdge.key, from: pairEdge.from, to: pairEdge.to } : { kind: 'none' };
  latest.current = { mode: mapMode, graph, selected: selection };
  useEffect(() => { events.emit(EVT.data, latest.current); }, [graph, mapMode, teamSel?.id, pairEdge?.key, taskSel?.id, taskSel?.kind, loopGroup?.id, previewKey, previewTaskKey]);
  useEffect(() => {
    const subs = [
      events.on(EVT.ready, () => events.emit(EVT.data, latest.current)),
      events.on(EVT.select, (s) => {
        setPreview(null);   // any click on either map ends a suggestion preview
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

  // ---------- filters ----------
  // "Show" picks whose promises, in one selector (it replaced a row of shortcut buttons that
  // repeated the filters below).
  const SHOW_OPTIONS = [opt('all', 'All promises'), opt('mine', 'My promises'), opt('tome', 'Promised to me'),
    opt('change', 'A change is waiting'), opt('loop', 'In a circular dependency')];
  const showValue = filters.owner ? 'mine' : filters.recordedBy ? 'tome' : filters.changePending ? 'change' : filters.inLoop ? 'loop' : 'all';
  const setShow = (v) => { setPair(null); setFilters((f) => ({ ...f, owner: v === 'mine' ? board.me : null,
    recordedBy: v === 'tome' ? board.me : null, changePending: v === 'change', inLoop: v === 'loop' })); };
  const setF = (k) => (v) => { setPair(null); setFilters((f) => ({ ...f, [k]: v })); };
  const nActive = activeFilterCount(filters);
  // The count on the "Filters" button: only the filters inside it (the two toggles are visible anyway).
  const innerActive = activeFilterCount({ ...filters, includeProposed: true, includeDelivered: true });
  const hot = all.filter((c) => c.confirmation === 'confirmed' && c.lifecycle !== 'fulfilled' && isHot(c))
    .sort((a, b) => (b.urgency?.score ?? 0) - (a.urgency?.score ?? 0));
  // Needs attention: which group comes first (it gets no grey line above it). Same order as shown.
  const firstGroup = [['decide', toDecide], ['confirm', toConfirm], ['loops', loops], ['overloaded', overloaded], ['hot', hot]]
    .find(([, list]) => list.length > 0)?.[0];
  const showProject = board?.scope.kind === 'global';

  // ---------- owes / owed ----------
  // Every promise list is colour-coded by side and sorted by it: blue "Owes" first, then teal
  // "Owed", then the rest, most urgent first within each. The side is seen from the team selected
  // on the map (or the team filter), otherwise from the person using the board.
  const perspective = mapMode === 'teams' && teamSel ? { key: teamSel.id, name: teamSel.name }
    : filters.team ? { key: teamKey(filters.team), name: filters.team } : null;
  const directionOf = (c) => {
    if (perspective) {
      const t = teamsOf(c);
      return teamKey(t.provider.name) === perspective.key ? 'owes' : teamKey(t.recipient.name) === perspective.key ? 'owed' : 'other';
    }
    return c.ownerId === board?.me ? 'owes' : c.capturedBy === board?.me ? 'owed' : 'other';
  };
  const sideLabel = perspective ? `${perspective.name}'s side` : 'Your side';
  const bySide = (list) => [...list].sort((a, b) => DIRECTION[directionOf(a)].rank - DIRECTION[directionOf(b)].rank
    || (b.urgency?.score ?? 0) - (a.urgency?.score ?? 0));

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
  const rowOpts = { showProject, busy, onConfirm: confirm, onReevaluate: recheck, directionOf,
    onDetails: (c, t = 0) => setDetails({ c, tab: t }) };
  // Actions from the Details window: close it, run the resolver, show the result on the board.
  const detailsAction = (name, payload, done) => { setDetails(null); run(name, payload, done); };
  // "Not a promise": a decision that a Blocks link needs no promise. It is saved, stops being
  // suggested and counted as a gap, and is drawn grey dashed on the task map. The message offers Undo,
  // and the link's panel on the task map offers "Suggest it again" later.
  const dismissLinks = async (ids, what) => {
    setBusy(true); setMessage(null);
    try {
      const r = await invoke('dismissSuggestions', { ids });
      setMessage(r?.error ? { type: 'error', text: r.error } : { type: 'success', undoDismiss: ids,
        text: `${what}: no longer suggested or counted under Blocks without a promise. On the task map it is drawn grey dashed.` });
      await loadSuggestions();
    } catch (e) { setMessage({ type: 'error', text: String(e) }); }
    setBusy(false);
  };
  const undoDismiss = (ids) => run('undismissSuggestions', { ids },
    (r) => `${r.count === 1 ? 'The link is' : `${r.count} links are`} suggested again, and count as Blocks without a promise until a promise covers them.`);
  // Suggested promise -> New commitment form, prefilled; or dismiss it for good.
  const suggestionOpts = { busy,
    onCreate: (x) => setCreating({ fromSuggestion: true, deliverableIssueKey: x.deliverable, dependentIssueKeys: [x.waiting],
      providerTeam: x.providerTeam ?? '', recipientTeam: x.recipientTeam ?? '', statement: x.statement,
      committedDate: x.suggestedDate ?? '', ownerId: x.ownerId }),
    onDismiss: (x) => dismissLinks([x.id], `${x.deliverable} → ${x.waiting} is marked as not a promise`),
    // Draws the suggestion on the team map (blue dashed) and explains what it would change.
    // Previews on the map in view (the task map when "Blocks without a promise" is open there).
    onPreview: (x) => { setPreviewFrom(taskSel?.kind === 'gaps' ? 'gaps' : 'suggestions');
      setPair(null); setTeamSel(null); setLoopSel(null); setTaskSel(null); setPreview(x); setTab(0); },
    previewId: preview?.id,
  };
  // Archived promises (project admins): listed in a window, each can be restored or deleted for good.
  const openArchived = async () => {
    setArchived({ loading: true });
    try { const r = await invoke('getArchived'); setArchived(r?.error ? { error: r.error } : { list: r.archived }); }
    catch (e) { setArchived({ error: String(e) }); }
  };
  const archivedAction = async (name, x, done) => { await run(name, { id: x.id }, done); openArchived(); };

  // Viewing only: nothing on screen this person can confirm, change or answer (a read-only viewer,
  // or someone from another team). The board says so once, instead of offering buttons that fail.
  const viewOnly = Boolean(board?.commitments?.length) && !board.isAdmin
    && !board.commitments.some((c) => c.canManage || c.canPropose || c.canDecide || c.isOwner || c.capturedBy === board.me);

  // Bulk capture: records every suggestion on screen as suggested, a few per call, then reports.
  const recordAll = async (list) => {
    setBusy(true); setMessage(null);
    let ids = list.map((x) => x.id); let recorded = 0; const skipped = [];
    try {
      while (ids.length) {
        setMessage({ type: 'information', text: `Recording promises… ${recorded} of ${list.length} so far.` });
        const r = await invoke('recordSuggestions', { ids });
        if (r?.error) throw new Error(r.error);
        recorded += r.recorded.length; skipped.push(...r.skipped);
        if (r.rest.length >= ids.length) break;          // nothing moved: stop rather than loop
        ids = r.rest;
      }
      setMessage({ type: skipped.length ? 'warning' : 'success', text: `Recorded ${recorded} promise(s), each awaiting its owner's confirmation.${
        skipped.length ? ` Skipped ${skipped.length}: ${skipped.map((x) => `${x.id.replace('>', ' → ')} (${x.why})`).join('; ')}.` : ''}` });
    } catch (e) { setMessage({ type: 'error', text: String(e.message ?? e) }); }
    await load(); await loadSuggestions();
    setBusy(false);
  };
  const dismissAll = (list) => dismissLinks(list.map((x) => x.id), `${list.length} link(s) are marked as not a promise`);
  const ackLoop = (lp, clear) => run('acknowledgeLoop', { id: lp.id, clear },
    () => (clear ? 'The loop is no longer marked as handled.' : 'Marked as handled by you. It stays listed until the loop is broken.'));
  // Every commitments table: sorted and colour-coded by side; high and critical rows highlighted.
  const table = (list, label, empty = 'No commitments match the current filters.') => {
    const rows = bySide(list);
    return (
      <DynamicTable head={commitmentHead(showProject, sideLabel)} rows={rows.map((c) => commitmentRow(c, rowOpts))}
        rowsPerPage={15} label={label}
        highlightedRowIndex={rows.map((c, i) => (isHot(c) ? i : -1)).filter((i) => i >= 0)}
        emptyView={<Text>{empty}</Text>} />
    );
  };
  // Blocks links without a promise: ONE list for the button's count, the table and the magenta
  // arrows. Every suggestion (links between teams, people or projects that no promise covers), plus
  // every magenta arrow on the task map that is not a suggestion (same team, dismissed, or a team
  // Jira does not know), so the count always matches what the map shows.
  // (A plain calculation, not a hook: it sits below the loading return above.)
  const gaps = (() => {
    const out = new Map((suggestions ?? []).map((x) => [x.id, x]));
    const node = (k) => taskGraph?.nodes?.find((n) => n.id === k);
    for (const e of taskGraph?.edges ?? []) {
      if (!e.strands.every((st) => st.status === 'link' || st.status === 'late')) continue;
      const id = `${e.from}>${e.to}`;
      const late = e.strands.some((st) => st.status === 'late');
      if (out.has(id)) { out.set(id, { ...out.get(id), late }); continue; }
      const a = node(e.from); const b = node(e.to);
      out.set(id, { id, deliverable: e.from, waiting: e.to, deliverableSummary: a?.summary ?? '', waitingSummary: b?.summary ?? '',
        providerTeam: a?.team ?? null, recipientTeam: b?.team ?? null, late, suggestedDate: a?.dueDate ?? b?.dueDate ?? null,
        // (Links inside one team, and links a filtered-out promise covers, are not gaps: taskModel
        // draws them grey, so they never reach this list.)
        // (Links marked "Not a promise" are drawn grey dashed, not magenta, so they never get here.)
        why: !a?.team || !b?.team ? 'Jira names no team or assignee for one side: set the Team field, or record the promise to name them'
          : 'Jira has the link, but it is not suggested (one of the tasks may already be done)' });
    }
    return [...out.values()].map((x) => (x.late ? { ...x, why: `${x.why}. The blocked task will finish late.` } : x));
  })();
  const showGaps = () => { setPreview(null); setTab(0); setMapMode('tasks'); setTaskSel({ kind: 'gaps' }); };

  // The header's "More" menu: occasional actions, admin ones last.
  const moreItems = [
    { key: 'reevaluate', label: 'Re-evaluate all against Jira', onClick: () => runSteps('reevaluateAll',
      (r) => `Re-evaluating… ${r.offset} of ${r.total} done.`, (r) => `Re-evaluated ${r.count} commitment(s) against Jira.`) },
    ...(board?.graph?.reading ? [{ key: 'evidence', label: 'Check delivery evidence', onClick: () => run('checkDeliveryEvidence', undefined, evidenceSummary) }] : []),
    ...(board?.graph?.publishing && board?.isAdmin ? [{ key: 'sync', label: 'Sync to Teamwork Graph', onClick: () => run('syncGraph', undefined, (r) => r.message) }] : []),
    ...((board?.isAdmin || board?.commitments?.some((c) => c.canArchive)) ? [{ key: 'archived', label: 'Archived promises', onClick: openArchived }] : []),
    ...(board?.isAdmin && board?.digestOn != null ? [
      { key: 'digest', label: 'Send weekly digest now', onClick: () => run('sendDigestNow', undefined, (r) => r.message) },
      { key: 'digest-toggle', label: board.digestOn ? 'Turn weekly digest off' : 'Turn weekly digest on',
        onClick: () => run('setDigest', { on: !board.digestOn }, (r) => r.message) },
    ] : []),
    ...(adminActions && board?.isAdmin ? adminActions({ run, runSteps }) : []),
  ];

  // What the always-visible table under the map lists: the promises of whatever is selected on it.
  const closeButton = (fn) => <Button spacing="compact" appearance="subtle" onClick={fn}>Close</Button>;
  let mapPanel = { heading: 'Promises', actions: null, list: [],
    empty: 'Select a box or an arrow on the map to list its promises here.' };
  const loopPanel = (heading, list, close) => ({
    heading, list, close,
    empty: 'No promises of this loop match the current filters.',
  });
  if (previewC) {
    // Suggestion preview: what recording it would change on the map, before anything is saved.
    const pairKeyOf = (c) => { const t = teamsOf(c); return `${teamKey(t.provider.name)}->${teamKey(t.recipient.name)}`; };
    const already = shown.filter((c) => pairKeyOf(c) === previewKey);
    const links = chainsOf([...shown, previewC]);
    const feeds = links.filter((l) => l.upstream.id === PREVIEW_ID).map((l) => l.downstream);
    const needs = links.filter((l) => l.downstream.id === PREVIEW_ID).map((l) => l.upstream);
    const before = new Set(teamLoops(openAll).map((l) => l.id));
    const closes = teamLoops([...openAll, previewC]).filter((l) => !before.has(l.id));
    const onMap = new Set(map.teams.map((t) => t.key));
    const fresh = [previewC.providerTeam, previewC.recipientTeam].filter((n) => !onMap.has(teamKey(n)));
    const named = (list) => list.map((d) => `${d.deliverableIssueKey} (${teamsOf(d).provider.name} → ${teamsOf(d).recipient.name})`).join(', ');
    // Task map: the two tasks, their dates, and the tasks further down that this promise would protect.
    const tNode = (k) => taskGraph?.nodes?.find((n) => n.id === k);
    const a = tNode(preview.deliverable); const b = tNode(preview.waiting);
    const downstream = [];
    for (let frontier = [preview.waiting], seen = new Set(frontier), hop = 0; frontier.length && hop < 3; hop += 1) {
      frontier = (taskGraph?.edges ?? []).filter((e) => frontier.includes(e.from) && !seen.has(e.to)).map((e) => e.to);
      frontier.forEach((k) => { seen.add(k); downstream.push(k); });
    }
    // (The previewed promise now sits on that link, so lateness is read from the suggestion or the box.)
    const lateBy = Boolean(preview.late || b?.lines?.some((l) => l.cls === 'due late'));
    const taskNotes = [
      `Today the link from ${preview.deliverable}${a?.team ? ` (${a.team})` : ''} to ${preview.waiting}${b?.team ? ` (${b.team})` : ''} is magenta dashed: Jira knows about it, but nobody agreed a date.`,
      `Recording it turns the link blue dashed until ${previewC.providerTeam} confirms it; then it is coloured by its health like every promise: green, orange or red.`,
      a?.dueDate || b?.dueDate ? `${preview.deliverable} is due ${a?.dueDate ?? 'with no date'}; ${preview.waiting} is due ${b?.dueDate ?? 'with no date'}.` : null,
      lateBy ? `Jira already says ${preview.waiting} will finish late because of it: the promise would be at risk from the start.` : null,
      downstream.length ? `It would also protect what ${preview.waiting} blocks: ${downstream.slice(0, 6).join(', ')}${downstream.length > 6 ? ' and more' : ''}. If ${preview.deliverable} slips, they count toward its urgency.` : null,
    ];
    const promises = (n) => `${n} promise${n === 1 ? '' : 's'}`;
    const due = previewC.committedDate ? `, due ${previewC.committedDate}` : '';
    // Roles only, never a person's name: the role that provides it is the side that confirms it.
    const teamNotes = [
      already.length
        ? `${previewC.providerTeam} already owes ${previewC.recipientTeam} ${promises(already.length)} (listed below). Recording this one adds it to that arrow as a blue dashed proposal${due}.`
        : `${previewC.providerTeam} owes ${previewC.recipientTeam} nothing yet. Recording it draws a new blue dashed arrow between them${due}.`,
      fresh.length ? `${fresh.join(' and ')} would appear on the map for the first time.` : null,
      feeds.length ? `Promises that would depend on it: ${named(feeds)}. If it slips, they are at risk too.` : null,
      needs.length ? `It would itself depend on: ${named(needs)}.` : null,
      closes.length ? `Careful: it closes a circular dependency (${closes[0].title}), so none of those teams could finish first.` : null,
      `It stays a proposal until ${previewC.providerTeam} confirms it; from then on it is tracked and scored.`,
    ];
    mapPanel = {
      heading: `Preview: ${preview.deliverable} blocks ${preview.waiting}`,
      subheading: `${previewC.providerTeam} → ${previewC.recipientTeam} · highlighted on the map`,
      notes: (mapMode === 'tasks' ? [...taskNotes, 'On the team map: ' + (already.length ? `one more promise on the ${previewC.providerTeam} → ${previewC.recipientTeam} arrow.` : `a new arrow from ${previewC.providerTeam} to ${previewC.recipientTeam}.`)]
        : teamNotes).filter(Boolean),
      // The main action first, then switching map, then going back; Close sits beside the heading.
      actions: (
        <>
          <Button spacing="compact" appearance="primary" onClick={() => suggestionOpts.onCreate(preview)}>Record promise…</Button>
          <Button spacing="compact" onClick={() => setMapMode(mapMode === 'tasks' ? 'teams' : 'tasks')}>{mapMode === 'tasks' ? 'See on the team map' : 'See on the task map'}</Button>
          <Button spacing="compact" appearance="subtle" iconBefore="arrow-left" onClick={() => { setPreview(null); if (previewFrom === 'gaps') showGaps(); else setTab(4); }}>
            {previewFrom === 'gaps' ? 'Back to the list' : 'Back to suggestions'}</Button>
        </>
      ),
      close: () => setPreview(null),
      list: already,
      empty: 'No other promises between these teams yet.',
    };
  } else if (mapMode === 'tasks' && taskSel?.kind === 'gaps') {
    // "Blocks without a promise": the magenta arrows. A late one is a schedule warning (the
    // blocked task will finish after its due date), not an urgency: urgency only scores promises.
    mapPanel = {
      heading: `Blocks links without a promise (${gaps.length})`,
      notes: ['Jira says one team\'s task blocks another team\'s, but nobody agreed a date. They are highlighted in magenta on the task map. A thicker one means the blocked task will finish late: a schedule warning, not an urgency score, because urgency is only scored for promises.'],
      close: () => setTaskSel(null),
      content: !suggestions ? <Spinner size="small" label="Looking for Blocks links in Jira" /> : suggestionError ? (
        <SectionMessage appearance="error" title="Could not list the Blocks links">
          <Text>{`${suggestionError}. The magenta arrows on the map are still right; try again in a moment.`}</Text>
          <Button spacing="compact" onClick={() => { setSuggestions(null); loadSuggestions(); }}>Try again</Button>
        </SectionMessage>
      ) : (
        <DynamicTable head={suggestionHead} label="Blocks links without a promise" rowsPerPage={10}
          rows={gaps.map((sg) => suggestionRow(sg, suggestionOpts))}
          emptyView={<Text>Every Blocks link between teams in scope has a promise, or was marked as not a promise.</Text>} />
      ),
    };
  } else if (mapMode === 'tasks' && taskSel?.kind === 'loop') {
    mapPanel = loopPanel(`Circular dependency: ${taskSel.title}`, taskCommitments, () => setTaskSel(null));
  } else if (mapMode === 'teams' && loopGroup) {
    mapPanel = loopPanel(`Circular dependency: ${loopSel.title ?? loopGroup.title}`,
      shown.filter((c) => { const t = teamsOf(c);
        return loopGroup.members.includes(teamKey(t.provider.name)) && loopGroup.members.includes(teamKey(t.recipient.name)); }),
      () => setLoopSel(null));
  } else if (mapMode === 'tasks' && taskSel) {
    // A link on the task map is one of four kinds (graphLayout.taskModel), and the panel says which:
    //   promised        a promise on screen covers it (coloured arrow): listed below
    //   link / late     magenta: no promise covers it, between two roles: offer to record one
    //   internal        thin grey: both tasks are one role's, an internal step: no promise needed
    //   filtered        grey dots: a promise covers it, but the filters hide it: show that promise
    //   dismissed       grey dashed: someone marked it "Not a promise": offer to suggest it again
    const isLink = taskSel.kind !== 'node';
    const teamOn = (k) => taskGraph?.nodes?.find((n) => n.id === k)?.team ?? '';
    const linkKind = isLink ? taskGraph?.edges?.find((e) => e.from === taskSel.from && e.to === taskSel.to)?.status : null;
    const hiddenCover = linkKind === 'filtered'
      ? all.filter((c) => c.deliverableIssueKey === taskSel.from && (c.dependentIssueKeys ?? []).includes(taskSel.to)) : [];
    const gap = isLink && taskCommitments.length === 0 && ['link', 'late'].includes(linkKind);
    const heading = !isLink ? `Promises on ${taskSel.id}`
      : linkKind === 'internal' ? `${taskSel.from} blocks ${taskSel.to} · within ${teamOn(taskSel.from) || 'one role'}`
        : linkKind === 'filtered' ? `${taskSel.from} blocks ${taskSel.to} · promise hidden by the filters`
          : linkKind === 'dismissed' ? `${taskSel.from} blocks ${taskSel.to} · marked as not a promise`
          : gap ? `${taskSel.from} blocks ${taskSel.to} · no promise yet` : `${taskSel.from} blocks ${taskSel.to}`;
    mapPanel = {
      heading,
      actions: (
        <Inline space="space.100" alignBlock="center">
          {issueLink(isLink ? taskSel.from : taskSel.id)}
          {gap && (
            <Button spacing="compact" onClick={() => setCreating({ deliverableIssueKey: taskSel.from, dependentIssueKeys: [taskSel.to],
              providerTeam: teamOn(taskSel.from), recipientTeam: teamOn(taskSel.to) })}>Record a promise for this link</Button>
          )}
          {linkKind === 'filtered' && <Button spacing="compact" onClick={() => setFilters(NO_FILTERS)}>Clear filters</Button>}
          {linkKind === 'dismissed' && (
            <Button spacing="compact" isDisabled={busy} onClick={() => undoDismiss([`${taskSel.from}>${taskSel.to}`])}>Suggest it again</Button>
          )}
        </Inline>
      ),
      close: () => setTaskSel(null),
      // A filtered-out link lists the promise that covers it, so it is never mistaken for a gap.
      list: linkKind === 'filtered' ? hiddenCover : taskCommitments,
      empty: !isLink ? 'No promise between roles is recorded on this task. Use New commitment to add one.'
        : linkKind === 'dismissed'
          ? `Someone decided this Blocks link between ${teamOn(taskSel.from) || 'one role'} and ${teamOn(taskSel.to) || 'another'} needs no promise, so it is not counted as a gap. Jira still has the link: remove it there if it is wrong, or choose Suggest it again.`
        : linkKind === 'internal'
          ? `Both tasks belong to ${teamOn(taskSel.from) || 'the same role'}: a step inside one role, not a hand-off between roles, so it needs no promise.`
          : linkKind === 'late'
            ? `No promise covers this Blocks link between ${teamOn(taskSel.from) || 'one role'} and ${teamOn(taskSel.to) || 'another'}, and ${taskSel.to} will finish after its due date. Record a promise so both sides agree on a date.`
            : `No promise covers this Blocks link between ${teamOn(taskSel.from) || 'one role'} and ${teamOn(taskSel.to) || 'another'}. Record a promise so both sides agree on a date.`,
    };
  } else if (mapMode === 'teams' && pairEdge) {
    mapPanel = {
      heading: `${pairEdge.from} → ${pairEdge.to}`,
      actions: (
        <ButtonGroup label="Pair actions">
          <Button spacing="compact" onClick={() => setCreating({ providerTeam: pairEdge.from, recipientTeam: pairEdge.to })}>
            Add a commitment between these teams
          </Button>
        </ButtonGroup>
      ),
      close: () => setPair(null),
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
        </ButtonGroup>
      ),
      close: () => setTeamSel(null),
      list: shown.filter((c) => { const t = teamsOf(c);
        return teamKey(t.provider.name) === teamSel.id || teamKey(t.recipient.name) === teamSel.id; }),
      empty: 'No commitments involving this team match the current filters.',
    };
  }

  return (
    <Stack space="space.200">
      {/* Header: one primary action; occasional ones in "More", so the main choice is easy to find.
          Jira already shows the page title above, so the board does not repeat it. */}
      <Inline space="space.100" alignBlock="center" alignInline="end">
        {/* progress sits here, beside the actions, so nothing below moves while it runs */}
        {busy && <Spinner size="small" label="Working" />}
        <Button appearance="primary" iconBefore="add" isDisabled={busy || !board} onClick={() => setCreating({})}>New commitment</Button>
        {board && (
          <Popup isOpen={moreOpen} onClose={() => setMoreOpen(false)} placement="bottom-end" role="dialog" label="More board actions"
            trigger={() => (
              <Button iconAfter="chevron-down" isSelected={moreOpen} isDisabled={busy} onClick={() => setMoreOpen(!moreOpen)}>More</Button>
            )}
            content={() => (
              <Box padding="space.100" xcss={{ width: '320px' }}>
                <Stack space="space.050">
                  {moreItems.map((it) => (
                    <Button key={it.key} appearance="subtle" shouldFitContainer
                      onClick={() => { setMoreOpen(false); if (it.confirm) setConfirming(it); else it.onClick(); }}>{it.label}</Button>
                  ))}
                  {/* what Covenant reads from and writes to Teamwork Graph on this site */}
                  {board.graph && <Text size="small" color="color.text.subtlest">{graphStatusText(board.graph)}</Text>}
                </Stack>
              </Box>
            )} />
        )}
      </Inline>
      {message && (
        <SectionMessage appearance={message.type}
          actions={busy ? [] : [
            ...(message.confirmId ? [<SectionMessageAction key="confirm" onClick={() => run('confirmCommitment', { id: message.confirmId },
              () => 'Confirmed. It is now tracked, scored and escalated when needed.')}>Confirm now</SectionMessageAction>] : []),
            ...(message.undoDismiss ? [<SectionMessageAction key="undo" onClick={() => undoDismiss(message.undoDismiss)}>Undo</SectionMessageAction>] : []),
            <SectionMessageAction key="dismiss" onClick={() => setMessage(null)}>Dismiss</SectionMessageAction>,
          ]}>
          <Text>{message.text}</Text>
        </SectionMessage>
      )}
      {board && all.length === 0 && (
        <EmptyState header="No promises between teams yet" headingLevel={3}
          description={`A promise records what one team will deliver to another, and by when. Covenant then warns both sides before it slips.${
            adminActions && board.isAdmin ? ' To look around first, choose More → Load demo data.' : ''}`}
          primaryAction={<Button appearance="primary" onClick={() => setCreating({})}>New commitment</Button>} />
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
          {/* Needs attention: grouped by what the person has to do, one tidy row per item (the
              issue and teams on the first line, the detail below in small text, the action on the right). */}
          {(hot.length > 0 || loops.length > 0 || toDecide.length > 0 || toConfirm.length > 0 || overloaded.length > 0) && (
            // No title: each group heading carries its own exclamation mark, the tint says how
            // serious the whole list is, and a grey line separates the groups.
            <Box xcss={hot.some((c) => c.urgency.level === 'critical') ? ATTENTION_CRITICAL : ATTENTION_WARNING}>
              <Stack space="space.200">
                {toDecide.length > 0 && (
                  <AttentionGroup first={firstGroup === 'decide'} title={`Changes waiting for your answer (${toDecide.length})`}>
                    {toDecide.map((c) => {
                      const t = teamsOf(c); const p = c.pendingChange;
                      return (
                        <AttentionRow key={`chg-${c.id}`} lead={issueLink(c.deliverableIssueKey)}
                          title={`${t.provider.name} → ${t.recipient.name}${p.newDate ? ` · ${p.oldDate ?? c.committedDate} → ${p.newDate}` : ' · new wording'}`}
                          detail={p.reason ? `Reason: ${p.reason}` : describeChange(p)}
                          actions={<Button spacing="compact" appearance="primary" isDisabled={busy} onClick={() => setDetails({ c, tab: 1 })}>Review</Button>} />
                      );
                    })}
                  </AttentionGroup>
                )}
                {toConfirm.length > 0 && (
                  <AttentionGroup first={firstGroup === 'confirm'} title={`Waiting for your confirmation (${toConfirm.length})`}>
                    {toConfirm.map((c) => {
                      const t = teamsOf(c);
                      return (
                        <AttentionRow key={`cnf-${c.id}`} lead={issueLink(c.deliverableIssueKey)}
                          title={`${t.provider.name} → ${t.recipient.name} · due ${c.committedDate}`} detail={c.statement}
                          actions={<Button spacing="compact" appearance="primary" isDisabled={busy}
                            onClick={() => run('confirmCommitment', { id: c.id }, () => 'Confirmed. It is now tracked, scored and escalated when needed.')}>Confirm</Button>} />
                      );
                    })}
                  </AttentionGroup>
                )}
                {loops.length > 0 && (
                  <AttentionGroup first={firstGroup === 'loops'} title={`Circular dependencies (${loops.length})`}>
                    {loops.map((lp) => {
                      const ack = board.loopAcks?.[lp.id];
                      return (
                        <AttentionRow key={lp.id} lead={<Lozenge appearance="discovery">⟲ Loop</Lozenge>}
                          title={`${lp.title} · ${lp.commitmentIds.length} promise(s) wait on each other`}
                          detail={[lp.wayOut?.text, ack ? `Being handled since ${String(ack.at).slice(0, 10)}.` : null].filter(Boolean).join(' ')}
                          actions={(
                            <ButtonGroup label="Loop actions">
                              <Button spacing="compact" appearance="subtle" onClick={() => showLoop(lp)}>Show on map</Button>
                              {ack
                                ? <Button spacing="compact" appearance="subtle" isDisabled={busy} onClick={() => ackLoop(lp, true)}>Not handled</Button>
                                : <Button spacing="compact" appearance="subtle" isDisabled={busy} onClick={() => ackLoop(lp, false)}>I am handling it</Button>}
                            </ButtonGroup>
                          )} />
                      );
                    })}
                  </AttentionGroup>
                )}
                {overloaded.length > 0 && (
                  <AttentionGroup first={firstGroup === 'overloaded'} title={`Overloaded teams (${overloaded.length})`}>
                    {overloaded.map((o) => (
                      <AttentionRow key={`ov-${o.team}`} lead={<Lozenge appearance="removed">Overloaded</Lozenge>}
                        title={`${o.team} · ${o.dueSoon} promise(s) due within 14 days, ${o.troubled} at risk or critical`}
                        detail="Move one to someone else, or agree a new date before it slips too."
                        actions={<Button spacing="compact" appearance="subtle" onClick={() => { setPair(null); setFilters({ ...NO_FILTERS, team: o.team }); setTab(1); }}>Show its promises</Button>} />
                    ))}
                  </AttentionGroup>
                )}
                {hot.length > 0 && (
                  <AttentionGroup first={firstGroup === 'hot'} critical={hot.some((c) => c.urgency.level === 'critical')} title={`Most urgent (${Math.min(5, hot.length)} of ${hot.length})`}>
                    {hot.slice(0, 5).map((c) => {
                      const t = teamsOf(c);
                      return (
                        <AttentionRow key={c.id} lead={<Inline space="space.050" alignBlock="center"><UrgencyLozenge u={c.urgency} />{issueLink(c.deliverableIssueKey)}</Inline>}
                          title={`${t.provider.name} → ${t.recipient.name} · due ${c.committedDate}`}
                          detail={reasonsOf(c).slice(0, 3).join(' · ')}
                          actions={<Button spacing="compact" appearance="subtle" onClick={() => showOnMap(t)}>Show on map</Button>} />
                      );
                    })}
                    {hot.length > 5 && (
                      <Inline>
                        <Button spacing="compact" onClick={() => { setPair(null); setFilters({ ...NO_FILTERS, minUrgency: 'high' }); setTab(1); }}>
                          {`Show all ${hot.length}`}
                        </Button>
                      </Inline>
                    )}
                  </AttentionGroup>
                )}
              </Stack>
            </Box>
          )}

          {/* Filters apply to every tab, including the map. The detailed ones sit behind one
              "Filters" button (it shows how many are on), so the board stays calm; the two view toggles
              people flip most, and the Blocks shortcut, stay visible beside it. It opens in place
              (not as a popup), so the dropdowns inside it never close it by accident. */}
          <Stack space="space.150">
            <Inline space="space.200" shouldWrap alignBlock="center">
              <Button iconBefore="filter" iconAfter={filtersOpen ? 'chevron-up' : 'chevron-down'} isSelected={filtersOpen}
                onClick={() => setFiltersOpen(!filtersOpen)}>
                {innerActive > 0 ? `Filters (${innerActive})` : 'Filters'}
              </Button>
              <Inline space="space.075" alignBlock="center">
                <Toggle id="f-proposed" isChecked={filters.includeProposed}
                  onChange={() => setF('includeProposed')(!filters.includeProposed)} />
                <Label labelFor="f-proposed">Show proposals</Label>
              </Inline>
              <Inline space="space.075" alignBlock="center">
                <Toggle id="f-delivered" isChecked={filters.includeDelivered}
                  onChange={() => setF('includeDelivered')(!filters.includeDelivered)} />
                <Label labelFor="f-delivered">Show delivered</Label>
              </Inline>
              {nActive > 0 && (
                <Button appearance="subtle" onClick={() => { setPair(null); setFilters(NO_FILTERS); }}>{`Clear filters (${nActive})`}</Button>
              )}
              {/* The one shortcut kept: Jira links between teams that nobody has promised a date for. */}
              <Button iconBefore="link" isSelected={taskSel?.kind === 'gaps' && mapMode === 'tasks' && tab === 0}
                onClick={() => (taskSel?.kind === 'gaps' && mapMode === 'tasks' && tab === 0 ? setTaskSel(null) : showGaps())}>
                {`Blocks without a promise${suggestions ? ` · ${gaps.length}` : ''}`}
              </Button>
            </Inline>
            {filtersOpen && (
              <Inline space="space.150" shouldWrap alignBlock="end">
                <Stack space="space.050">
                  <Label labelFor="f-show">Show</Label>
                  <Select id="f-show" options={SHOW_OPTIONS} value={SHOW_OPTIONS.find((o) => o.value === showValue)}
                    onChange={(o) => setShow(o?.value ?? 'all')} />
                </Stack>
                <Stack space="space.050">
                  <Label labelFor="f-search">Search</Label>
                  <Textfield id="f-search" width={200} value={filters.search} placeholder="Text, issue key or team"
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
              </Inline>
            )}
          </Stack>

          <Stack space="space.050">
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Text>
                {`Showing ${shown.length} of ${all.length} commitment(s) between ${map.teams.length} team(s).`}
                {board.truncated ? ' Only the first 500 commitments are loaded: filter by project or team to narrow it.' : ''}
                {viewOnly ? ' You are viewing: you can explore everything here, and record a new promise; to confirm or change one you need to be its owner, the person waiting for it, a lead of one of its teams, or a project admin.' : ''}
              </Text>
              {board.hidden > 0 && (
                <Button spacing="compact" appearance="subtle" isSelected={showHidden} onClick={() => setShowHidden(!showHidden)}>
                  {`${board.hidden} hidden from you: ${showHidden ? 'hide details' : 'why?'}`}
                </Button>
              )}
            </Inline>
            {/* Hidden promises: Jira does not let this person open the issue or comment they were
                recorded from, so Covenant shows only where they are, never what was promised. */}
            {showHidden && board.hidden > 0 && (
              <SectionMessage appearance="information" title={`${board.hidden} promise(s) you cannot see`}>
                <Stack space="space.050">
                  {hiddenGroups(board.hiddenList ?? []).map((g) => (
                    <Text key={g.key}>{`${g.count} in project ${g.projectKey ?? 'unknown'}, recorded from a Jira ${g.sourceKind} you do not have access to.`}</Text>
                  ))}
                  <Text>Covenant follows Jira's permissions: a promise stays hidden while its source is restricted to a group or role you are not in. Ask a project admin of that project to give you access to the issue or comment, and it appears here.</Text>
                </Stack>
              </SectionMessage>
            )}
          </Stack>

          <Tabs id="covenant-board" selected={tab} onChange={setTab}>
            <TabList>
              <Tab>Map</Tab>
              <Tab>{`Commitments (${shown.length})`}</Tab>
              <Tab>{`Teams (${map.teams.length})`}</Tab>
              <Tab>{`Chains (${map.chains.length})`}</Tab>
              <Tab>{suggestions ? `Suggestions (${suggestions.length})` : 'Suggestions'}</Tab>
              <Tab>Track record</Tab>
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
                {/* Panel layout: heading (and Close, top right, where people look to dismiss it),
                    an optional subheading, then the actions on their own row, left-aligned under the
                    heading they act on, then the notes. A long heading never pushes buttons around. */}
                <Stack space="space.100">
                  <Inline space="space.200" spread="space-between" alignBlock="start">
                    <Stack space="space.025">
                      <Heading as="h3">{mapPanel.heading}</Heading>
                      {mapPanel.subheading && <Text size="small" color="color.text.subtle">{mapPanel.subheading}</Text>}
                    </Stack>
                    {mapPanel.close && closeButton(mapPanel.close)}
                  </Inline>
                  {mapPanel.actions && <Inline space="space.100" alignBlock="center" shouldWrap>{mapPanel.actions}</Inline>}
                  {(mapPanel.notes ?? []).map((t) => <Text key={t}>{t}</Text>)}
                  {mapPanel.content ?? table(mapPanel.list, mapPanel.heading, mapPanel.empty)}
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
              {/* One home for the numbers per team and per pair of teams (the map shows the same as a picture). */}
              <Stack space="space.300">
                <Stack space="space.100">
                  <Heading as="h3">Per team</Heading>
                  <DynamicTable head={teamHead} rows={map.teams.map((t) => teamRow(t, (name) => { setPair(null); setFilters((f) => ({ ...f, team: name })); setTab(0); }))}
                    rowsPerPage={20} label="Commitments per team" emptyView={<Text>No teams match the current filters.</Text>} />
                </Stack>
                {board.teamLeads && (
                  <TeamLeads leads={board.teamLeads} teams={map.teams.map((t) => t.name)} isAdmin={board.isAdmin} busy={busy}
                    onSet={(team, accountId, remove) => run('setTeamLead', { team, accountId, remove }, (r) => r.message)} />
                )}
                <Stack space="space.100">
                  <Heading as="h3">{`Between teams (${map.edges.length} pair(s))`}</Heading>
                  {map.edges.length > 0 && (
                    <HorizontalStackBarChart title="Commitments between teams" subtitle="Provider → waiting team, by status"
                      data={chartData(map.edges)} xAccessor="pair" yAccessor="count" colorAccessor="status"
                      height={Math.max(200, Math.min(15, map.edges.length) * 48 + 120)} />
                  )}
                  <DynamicTable head={edgeHead} rows={map.edges.map(edgeRow)} rowsPerPage={20} label="Commitments between teams"
                    emptyView={<Text>No team pairs match the current filters.</Text>} />
                </Stack>
              </Stack>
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
                {suggestions?.length > 1 && (
                  <ButtonGroup label="All suggestions">
                    <Button isDisabled={busy} onClick={() => setConfirming({ appearance: 'primary', onClick: () => recordAll(suggestions),
                      confirm: { title: `Record all ${suggestions.length} as promises?`, label: `Record ${suggestions.length} promises`,
                        text: `Each is recorded as suggested: the wording, the teams, the blocking task's assignee as owner and its due date (one with no due date is skipped). Each starts as awaiting confirmation, and each owner gets one comment asking them to confirm or correct it.` } })}>
                      {`Record all ${suggestions.length}…`}
                    </Button>
                    <Button appearance="subtle" isDisabled={busy} onClick={() => setConfirming({ onClick: () => dismissAll(suggestions),
                      confirm: { title: `Dismiss all ${suggestions.length} suggestions?`, label: 'Dismiss all',
                        text: 'They are marked as not promises: no longer suggested or counted as Blocks without a promise, and drawn grey dashed on the task map. The Jira links stay as they are, and you can undo it.' } })}>
                      Dismiss all…
                    </Button>
                  </ButtonGroup>
                )}
                {suggestionError && (
                  <SectionMessage appearance="error" title="Could not look for suggestions">
                    <Text>{suggestionError}</Text>
                    <Button spacing="compact" onClick={() => { setSuggestions(null); loadSuggestions(); }}>Try again</Button>
                  </SectionMessage>
                )}
                {!suggestions ? <Spinner size="small" label="Looking for Blocks links in Jira" /> : (
                  <DynamicTable head={suggestionHead} label="Suggested promises" rowsPerPage={15}
                    rows={suggestions.map((sg) => suggestionRow(sg, suggestionOpts))}
                    emptyView={<Text>No uncovered hand-offs: every Blocks link between teams in scope has a promise, or was marked as not a promise.</Text>} />
                )}
              </Stack>
              </Box>
            </TabPanel>

            <TabPanel>
              <Box xcss={FULL_WIDTH}>
                <TrackRecord record={board.trackRecord} />
              </Box>
            </TabPanel>
          </Tabs>
        </Stack>
      )}

      {confirming && (
        <ModalTransition>
          <Modal onClose={() => setConfirming(null)} label={confirming.confirm.title}>
            <ModalHeader><ModalTitle appearance={confirming.appearance ? undefined : 'danger'}>{confirming.confirm.title}</ModalTitle></ModalHeader>
            <ModalBody><Text>{confirming.confirm.text}</Text></ModalBody>
            <ModalFooter>
              <Button appearance="subtle" onClick={() => setConfirming(null)}>Cancel</Button>
              <Button appearance={confirming.appearance ?? 'danger'} onClick={() => { const it = confirming; setConfirming(null); it.onClick(); }}>{confirming.confirm.label}</Button>
            </ModalFooter>
          </Modal>
        </ModalTransition>
      )}

      {archived && (
        <ModalTransition>
          <Modal onClose={() => setArchived(null)} width="x-large" label="Archived promises">
            <ModalHeader><ModalTitle>Archived promises</ModalTitle></ModalHeader>
            <ModalBody>
              <Stack space="space.100">
                <Text>Hidden from the map, the tables, the issue panel and Teamwork Graph, and not scored or escalated. Their history is kept. Restore one to track it again, or delete it for good.</Text>
                {archived.loading && <Spinner label="Loading archived promises" />}
                {archived.error && <Text color="color.text.danger">{archived.error}</Text>}
                {archived.list && (
                  <DynamicTable label="Archived promises" rowsPerPage={10}
                    head={{ cells: [{ key: 'p', content: 'Promise' }, { key: 't', content: 'Teams' }, { key: 'a', content: 'Archived' }, { key: 'x', content: 'Actions' }] }}
                    rows={archived.list.map((x) => ({ key: x.id, cells: [
                      { key: 'p', content: <Stack space="space.0">{issueLink(x.deliverableIssueKey)}<Text size="small">{x.statement}</Text></Stack> },
                      { key: 't', content: `${x.providerTeam ?? '?'} → ${x.recipientTeam ?? '?'}` },
                      { key: 'a', content: <Stack space="space.0"><Inline space="space.050" alignBlock="center">
                        <Text size="small">{String(x.archived?.at ?? '').slice(0, 10)} by</Text>{x.archived?.by && <User accountId={x.archived.by} />}</Inline>
                        {x.archived?.reason && <Text size="small">{`Why: ${x.archived.reason}`}</Text>}</Stack> },
                      { key: 'x', content: (
                        <ButtonGroup label="Archived promise actions">
                          <Button spacing="compact" isDisabled={busy} onClick={() => archivedAction('restoreCommitment', x, (r) => r.message)}>Restore</Button>
                          <Button spacing="compact" appearance="subtle" isDisabled={busy} onClick={() => { setArchived(null); setConfirming({ onClick: () => archivedAction('deleteCommitment', x, (r) => r.message),
                            confirm: { title: `Delete the promise on ${x.deliverableIssueKey} for good?`, label: 'Delete for good',
                              text: 'Its record and history are removed and cannot be restored. How it turned out still counts in the track record.' } }); }}>Delete…</Button>
                        </ButtonGroup>) },
                    ] }))}
                    emptyView={<Text>No archived promises.</Text>} />
                )}
              </Stack>
            </ModalBody>
            <ModalFooter><Button appearance="subtle" onClick={() => setArchived(null)}>Close</Button></ModalFooter>
          </Modal>
        </ModalTransition>
      )}

      {details && board && (
        <Details c={details.c} all={all} initialTab={details.tab} onClose={() => setDetails(null)} onAction={detailsAction}
          onPreview={(p) => invoke('previewChange', p)} />
      )}

      {creating && board && (
        <NewCommitment board={board} preset={creating} onClose={() => setCreating(null)}
          onCreated={async (r) => {
            setCreating(null);
            setPreview(null);    // a previewed suggestion is now a real (awaiting confirmation) promise
            loadSuggestions();   // a suggestion that became a promise drops off the list
            // Offer to confirm straight away when this person may (owner or project admin).
            setMessage({ type: 'success', text: r.message, confirmId: r.canConfirm ? r.id : null });
            await load();
          }} />
      )}
    </Stack>
  );
};

// Team leads: named per team by a project admin. A lead may confirm promises, propose changes and
// accept or reject changes for promises their team makes or waits for, without being a project
// admin. Archiving stays with project admins.
const TeamLeads = ({ leads, teams, isAdmin, busy, onSet }) => {
  const [team, setTeam] = useState(null);
  const [person, setPerson] = useState(null);
  const rows = Object.entries(leads).flatMap(([k, v]) => v.leads.map((id) => ({ key: `${k}-${id}`, team: v.name, id })));
  const options = [...new Set([...teams, ...Object.values(leads).map((v) => v.name)])].sort().map((t) => ({ label: t, value: t }));
  return (
    <Stack space="space.100">
      <Heading as="h3">Team leads</Heading>
      <Text>A team lead can confirm promises, propose changes and accept or reject them for promises their team makes or waits for, without being a project admin. Only project admins archive promises.</Text>
      <DynamicTable label="Team leads" rowsPerPage={10}
        head={{ cells: [{ key: 't', content: 'Team' }, { key: 'p', content: 'Lead' }, ...(isAdmin ? [{ key: 'x', content: '' }] : [])] }}
        rows={rows.map((r) => ({ key: r.key, cells: [{ key: 't', content: r.team }, { key: 'p', content: <User accountId={r.id} /> },
          ...(isAdmin ? [{ key: 'x', content: <Button spacing="compact" appearance="subtle" isDisabled={busy} onClick={() => onSet(r.team, r.id, true)}>Remove</Button> }] : [])] }))}
        emptyView={<Text>No team leads yet{isAdmin ? ': add one below.' : '. A project admin can name them.'}</Text>} />
      {isAdmin && (
        <Inline space="space.100" alignBlock="end" shouldWrap>
          <Stack space="space.050"><Label labelFor="lead-team">Team</Label>
            <Select inputId="lead-team" options={options} value={team} onChange={setTeam} placeholder="Pick a team" /></Stack>
          <UserPicker label="Lead" name="lead-person" placeholder="Pick a person" onChange={(u) => setPerson(u?.id ?? null)} />
          <Button isDisabled={busy || !team || !person} onClick={() => onSet(team.value, person, false)}>Add lead</Button>
        </Inline>
      )}
    </Stack>
  );
};

// Track record tab: how often each promising team kept its promises, and how much dates moved.
// "Kept" means the waiting team was never surprised: delivered by the date first promised, or by a
// date both sides agreed to move it to in time.
const pct = (v) => (v == null ? '–' : `${v}%`);
const recordHead = { cells: [
  { key: 'team', content: 'Promising team', isSortable: true }, { key: 'kept', content: 'Kept', isSortable: true },
  { key: 'first', content: 'On the first date', isSortable: true }, { key: 'closed', content: 'Closed', isSortable: true },
  { key: 'how', content: 'On time · after agreed change · late · missed' },
  { key: 'late', content: 'Average days late', isSortable: true }, { key: 'moved', content: 'Average days moved', isSortable: true },
  { key: 'now', content: 'Open now' },
] };
const keptLozenge = (v) => (v == null ? <Text>–</Text>
  : <Lozenge appearance={v >= 85 ? 'success' : v >= 65 ? 'moved' : 'removed'}>{pct(v)}</Lozenge>);
const recordRow = (r, i) => ({ key: `${r.team}-${i}`, cells: [
  { key: r.team, content: <Strong>{r.team}</Strong> },
  { key: r.keptRate ?? -1, content: keptLozenge(r.keptRate) },
  { key: r.firstDateRate ?? -1, content: pct(r.firstDateRate) },
  { key: r.closed, content: String(r.closed) },
  { key: 'how', content: `${r.onTime} · ${r.afterChange} · ${r.late} · ${r.missed}` },
  { key: r.avgLateBy, content: r.late + r.missed ? `${r.avgLateBy} d` : '–' },
  { key: r.avgDaysMoved, content: r.moves ? `${r.avgDaysMoved} d` : '–' },
  { key: 'now', content: r.open == null ? '' : `${r.open} open${r.troubled ? `, ${r.troubled} at risk or breached` : ''}` },
] });
const TrackRecord = ({ record }) => {
  if (!record || !record.total.closed) {
    return <EmptyState header="No track record yet" headingLevel={3}
      description="When a promise is delivered, or its date passes without delivery, Covenant notes how it turned out. Each team's track record builds up here." />;
  }
  const t = record.total;
  return (
    <Stack space="space.300">
      <Stack space="space.100">
        <Text>{`${t.keptRate}% of ${t.closed} closed promises were kept: delivered by the date first promised (${t.firstDateRate}%), or by a date both sides agreed to move it to in time. ${t.late + t.missed} surprised the waiting team${t.late + t.missed ? `, by ${t.avgLateBy} days on average` : ''}.`}</Text>
        <Text size="small">Least reliable teams first. Archived and deleted promises still count; a promise you cannot see is left out.</Text>
      </Stack>
      <DynamicTable head={recordHead} rows={record.teams.map(recordRow)} label="Track record per team" rowsPerPage={20} />
      <Stack space="space.100">
        <Heading as="h3">By month</Heading>
        <DynamicTable label="Track record by month" rowsPerPage={6}
          head={{ cells: [{ key: 'm', content: 'Month closed' }, { key: 'k', content: 'Kept' }, { key: 'c', content: 'Closed' },
            { key: 'h', content: 'On time · after agreed change · late · missed' }] }}
          rows={record.months.map((m) => ({ key: m.team, cells: [{ key: 'm', content: m.team }, { key: 'k', content: keptLozenge(m.keptRate) },
            { key: 'c', content: String(m.closed) }, { key: 'h', content: `${m.onTime} · ${m.afterChange} · ${m.late} · ${m.missed}` }] }))} />
      </Stack>
    </Stack>
  );
};

// One line on how Covenant uses Teamwork Graph on this site.
const graphStatusText = (g) => [
  g.reading ? 'Reads the owning team and linked code of each deliverable (More → Check delivery evidence).'
    : 'Reading the owning team and linked code is not set up yet.',
  g.publishing ? 'Promises are published to the graph, linked to their Jira issues.'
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

// ---------- Needs attention layout ----------
// One group: a bold heading with its count, then its rows.
// The exclamation mark beside it is the warning one, or the red critical one when the group holds
// a critical promise. Every group but the first starts with a full-width grey line (first = true skips
// it), so the groups stay apart without boxing each one.
const AttentionGroup = ({ title, critical = false, first = false, children }) => (
  <Stack space="space.075">
    {!first && <Box xcss={ATTENTION_DIVIDER} />}
    <Inline space="space.075" alignBlock="center">
      {critical
        ? <Icon glyph="error" size="small" label="" primaryColor="color.icon.danger" secondaryColor="color.icon.inverse" />
        : <Icon glyph="warning" size="small" label="" primaryColor="color.icon.warning" secondaryColor="color.icon.warning.inverse" />}
      <Text><Strong>{title}</Strong></Text>
    </Inline>
    {children}
  </Stack>
);
// One row: the issue (or a tag) and a one-line summary, the detail in small text underneath, and
// the action on the right, so every row lines up the same way.
const AttentionRow = ({ lead, title, detail, actions }) => (
  <Inline space="space.200" spread="space-between" alignBlock="center">
    <Stack space="space.025">
      <Inline space="space.100" alignBlock="center" shouldWrap>{lead}<Text>{title}</Text></Inline>
      {detail && <Text size="small" color="color.text.subtle">{detail}</Text>}
    </Stack>
    {actions}
  </Inline>
);

// Hidden promises grouped by project and kind of source, for "why?".
const hiddenGroups = (list) => {
  const groups = new Map();
  for (const h of list) {
    const key = `${h.projectKey}:${h.sourceKind}`;
    groups.set(key, { key, projectKey: h.projectKey, sourceKind: h.sourceKind === 'comment' ? 'comment' : 'issue', count: (groups.get(key)?.count ?? 0) + 1 });
  }
  return [...groups.values()];
};
