// Layout for the two visual maps, drawn by resources/depgraph inside a UI Kit Frame:
//   team map: teams as boxes, one arrow per promise (providing team -> waiting team)
//   task map: Jira tasks as boxes, one arrow per Blocks link; links that carry a promise between
//             teams are coloured by that promise
// Pure functions (no DOM, no Forge calls): the page builds the model, the frame only draws it, and
// the layout is unit-tested.
//
// How the layout works (a simplified "layered" graph drawing):
//  1. Columns. A box's column is the length of the longest chain of arrows that ends at it, so
//     arrows run left to right. Boxes in a loop (A -> B -> C -> A) are first gathered into one framed
//     group that takes a single column, so no arrow has to point backwards; a box nothing points at
//     sits just left of the first box it feeds.
//  2. Lanes. An arrow that skips columns gets an invisible "lane" slot in every column it crosses,
//     so it travels between the boxes instead of underneath them.
//  3. Order and spacing. Boxes and lanes in each column are reordered a few times by the average
//     position of their neighbours, which removes most crossings. Each column is then stacked with
//     equal gaps and centred on a common middle line.
//  4. Ports. Every arrow gets its own entry and exit point on a box side, ordered by where it comes
//     from or goes to, so arrows never overlap where they touch a box.
//  5. Routing. Straight segments with small rounded corners, and a short horizontal stub at each end
//     so arrowheads meet boxes square on. Arrows that point backwards (cycles) run along a channel
//     under the drawing, through the gaps between columns.

import { alertFrom, buildTeamMap, loopsOf, roleFromLabels, statusOf, teamKey, teamsOf } from './teams.js';

// Worst first: an arrow takes the colour of its most troubled commitment. On the maps, 'critical'
// replaces 'breached' and the critical at-risk promises (alertFrom in teams.js), so an arrow is red
// exactly when its promises carry the red circle and yellow exactly when they carry the triangle.
// 'preview' is a suggested promise drawn while its suggestion is being previewed.
export const SEVERITY = ['critical', 'breached', 'at_risk', 'proposed', 'preview', 'on_track', 'delivered'];
export const PREVIEW_ID = '__preview';
// The colour class of one promise on a map.
export const mapStatus = (c) => (c.id === PREVIEW_ID ? 'preview'
  : alertFrom(c.status, c.urgency?.level) === 'critical' ? 'critical' : c.status);
export const worstStatus = (counts) => SEVERITY.find((s) => (counts?.[s] ?? 0) > 0) ?? 'on_track';

export const GEOMETRY = Object.freeze({
  nodeW: 180, nodeH: 56, colGap: 120, rowGap: 30, laneGap: 10, pad: 24, strandGap: 8, maxStrands: 6, stub: 14, corner: 8,
});

const HOT = ['high', 'critical'];
const URGENCY_RANK = { none: 0, low: 1, medium: 2, high: 3, critical: 4 };
const hottest = (levels) => levels.reduce((a, b) => ((URGENCY_RANK[b] ?? 0) > (URGENCY_RANK[a] ?? 0) ? b : a), 'none');
const bySeverity = (a, b) => SEVERITY.indexOf(a.status) - SEVERITY.indexOf(b.status) || (b.urgency?.score ?? 0) - (a.urgency?.score ?? 0);
const shorten = (s, n) => (s && s.length > n ? `${s.slice(0, n - 1)}…` : s ?? '');

// Status mix of a set of promises, worst first, as [[status, count]]: drawn as the coloured
// segments on a box's edges. Arrows enter a box on the left and leave on the right, so the left
// edge shows the promises it waits on and the right edge the promises it makes (or delivers).
const mixOf = (statuses) => SEVERITY.map((st) => [st, statuses.filter((x) => x === st).length]).filter(([, n]) => n);

// The promises between two boxes become one arrow ("strand") per status, worst first: nothing is
// absorbed into another colour. An arrow carrying several promises of the same status gets a count
// (`count` > 1); it is bold if any of them is high or critical, and lists them in its tooltip.
function strandsByStatus(id, list) {
  const sorted = [...list].sort(bySeverity);
  return SEVERITY.filter((st) => sorted.some((c) => c.status === st)).map((st) => {
    const same = sorted.filter((c) => c.status === st);
    return { id: `${id}:${st}`, status: st, count: same.length,
      urgency: { level: hottest(same.map((c) => c.urgency?.level ?? 'none')), score: Math.max(...same.map((c) => c.urgency?.score ?? 0)) },
      promises: same.map((c) => ({ id: c.id, status: c.status, statement: c.statement, deliverableIssueKey: c.deliverableIssueKey,
        committedDate: c.committedDate, urgency: c.urgency ?? null, teams: c.teams })) };
  });
}

// ---------- models ----------

// Team map model from commitments (already filtered by the page).
export function graphModel(commitments) {
  const map = buildTeamMap(commitments);
  // Each promise gets its map colour class once; boxes and arrows both use it.
  for (const e of map.edges) for (const c of e.commitments) c.status = mapStatus(c);
  const hotByTeam = {};
  const owesBy = {};   // team key -> map statuses of the promises it owes (right edge)
  const owedBy = {};   // team key -> map statuses of the promises it waits on (left edge)
  for (const e of map.edges) {
    for (const c of e.commitments) {
      if (HOT.includes(c.urgency?.level)) (hotByTeam[e.from.trim().toLowerCase()] ??= []).push(c.urgency.level);
      (owesBy[e.from.trim().toLowerCase()] ??= []).push(c.status);
      (owedBy[e.to.trim().toLowerCase()] ??= []).push(c.status);
    }
  }
  const nodes = map.teams.map((t) => {
    const owesTroubled = t.owes.at_risk + t.owes.breached;
    return {
      id: t.key, name: t.name, kind: 'team',
      owes: t.owes.total, owesTroubled, owed: t.owed.total, owedTroubled: t.owed.at_risk + t.owed.breached,
      status: worstStatus(t.owes.total ? t.owes : t.owed),
      leftMix: mixOf(owedBy[t.key] ?? []), rightMix: mixOf(owesBy[t.key] ?? []),   // left: waits on; right: owes
      hot: (hotByTeam[t.key] ?? []).length, hotLevel: hottest(hotByTeam[t.key] ?? []),
      // the warnings on the box, by the same rule as the arrows: promises it owes
      critical: (owesBy[t.key] ?? []).filter((x) => x === 'critical').length,
      atRisk: (owesBy[t.key] ?? []).filter((x) => x === 'at_risk').length,
      lines: [
        { text: shorten(t.name, 22), cls: 'name' },
        // same order as the coloured edges: waits on (left) · owes (right)
        { text: shorten(`waits on ${t.owed.total} · owes ${t.owes.total}${owesTroubled ? ` (${owesTroubled} at risk)` : ''}`, 34), cls: 'sub' },
      ],
    };
  });
  const keyOf = (name) => map.teams.find((t) => t.name === name)?.key ?? String(name).trim().toLowerCase();
  const edges = map.edges.map((e) => ({
    id: e.key, from: keyOf(e.from), to: keyOf(e.to), fromName: e.from, toName: e.to,
    total: e.counts.total, troubled: e.commitments.filter((c) => ['critical', 'breached', 'at_risk'].includes(c.status)).length, counts: e.counts,
    status: worstStatus(e.counts), nextDue: e.nextDue, mostUrgent: e.mostUrgent,
    hotLevel: hottest(e.commitments.map((c) => c.urgency?.level ?? 'none')),
    strands: strandsByStatus(e.key, e.commitments),   // buildTeamMap already gives each its status
  }));
  return { nodes, edges };
}

// The team a task belongs to: Jira's Team field, else a "team-<name>" label matching a known team,
// else the providing team of a commitment it delivers.
export function teamOfTask(key, task, commitments, knownTeams) {
  if (task?.team) return task.team;
  const byLabel = roleFromLabels(task?.labels, knownTeams);
  if (byLabel) return byLabel;
  const c = commitments.find((x) => x.deliverableIssueKey === key);
  return c ? teamsOf(c).provider.name : null;
}

// Task map model.
//   commitments: filtered commitments; their deliverables and waiting issues are the tasks shown
//   tasks: { [key]: { summary, dueDate, status, resolved, blocks: [key], team, labels } } from Jira
//   context: every active commitment, whatever the filters. Teams, lateness and "is this link
//            promised?" are read from it, so a filter never makes a promised link look unpromised
//            or a task's team unknown.
// A Blocks link with no promise on screen is drawn as one of:
//   link / late  no promise covers it, between two teams (a gap; late = the blocked task runs late)
//   internal     both tasks belong to the same team: an internal step, not a promise between teams
//   filtered     a promise covers it, but the filters hide that promise
//   dismissed    someone marked it "Not a promise" (dismissed: ["A-1>A-2", ...]): a decision that no
//                promise is needed, so it is no longer a gap
export function taskModel(commitments, tasks, today, { context = commitments, dismissed = [] } = {}) {
  const notPromise = new Set(dismissed);
  const keys = new Set(Object.keys(tasks));
  const knownTeams = [...new Set(context.flatMap((c) => { const t = teamsOf(c); return [t.provider.name, t.recipient.name]; }))];
  // How late each task will finish, from the risk engine's downstream impact.
  const late = {};
  for (const c of context) for (const i of c.impact ?? []) if ((i.days ?? 0) > 0) late[i.issueKey] = Math.max(late[i.issueKey] ?? 0, i.days);
  const covered = new Set(context.flatMap((c) => (c.dependentIssueKeys ?? []).map((d) => `${c.deliverableIssueKey}>${d}`)));
  const delivering = (k) => commitments.filter((c) => c.deliverableIssueKey === k);
  const colourOf = (c) => mapStatus({ id: c.id, status: statusOf(c), urgency: c.urgency });

  const nodes = [...keys].map((k) => {
    const t = tasks[k];
    const own = delivering(k);
    const levels = own.map((c) => c.urgency?.level ?? 'none');
    const overdue = t.dueDate && !t.resolved && t.dueDate < today;
    const lateBy = late[k] ?? 0;
    const status = own.length ? worstStatus(Object.fromEntries(own.map((c) => [statusOf(c), 1])))
      : t.resolved ? 'delivered' : (lateBy || overdue) ? 'at_risk' : 'task';
    const team = teamOfTask(k, t, context, knownTeams);
    return {
      id: k, name: k, kind: 'task', w: 200, h: 62, status, team, summary: t.summary, dueDate: t.dueDate,
      critical: own.filter((c) => colourOf(c) === 'critical').length,   // warnings: promises it delivers
      atRisk: own.filter((c) => colourOf(c) === 'at_risk').length,
      leftMix: mixOf(commitments.filter((c) => (c.dependentIssueKeys ?? []).includes(k)).map(colourOf)),   // waits on
      rightMix: mixOf(own.map(colourOf)),                                                                 // delivers
      hot: levels.filter((l) => HOT.includes(l)).length, hotLevel: hottest(levels),
      lines: [
        { text: shorten(`${k}${team ? ` · ${team}` : ''}`, 26), cls: 'name' },
        { text: shorten(t.summary, 30), cls: 'sub' },
        { text: t.resolved ? 'done' : t.dueDate ? `due ${t.dueDate}${lateBy ? ` · ${lateBy} d late` : overdue ? ' · overdue' : ''}` : 'no due date',
          cls: (lateBy || overdue) && !t.resolved ? 'due late' : 'due' },
      ],
    };
  });

  // Edges: Jira Blocks links between shown tasks, plus waiting issues a commitment names without a link.
  const edges = new Map();
  const edge = (from, to) => {
    const id = `${from}->${to}`;
    if (!edges.has(id)) edges.set(id, { id, from, to, fromName: from, toName: to, linked: false, strands: [] });
    return edges.get(id);
  };
  for (const k of keys) for (const b of tasks[k].blocks ?? []) if (keys.has(b)) edge(k, b).linked = true;
  for (const c of commitments) {
    for (const d of c.dependentIssueKeys ?? []) {
      if (!keys.has(c.deliverableIssueKey) || !keys.has(d)) continue;
      const t = teamsOf(c);
      edge(c.deliverableIssueKey, d).strands.push({ id: c.id, status: colourOf(c), urgency: c.urgency ?? null,
        statement: c.statement, deliverableIssueKey: c.deliverableIssueKey, committedDate: c.committedDate,
        teams: `${t.provider.name} → ${t.recipient.name}` });
    }
  }
  const teamOf = Object.fromEntries(nodes.map((n) => [n.id, n.team]));
  const bare = (e) => {
    if (covered.has(`${e.from}>${e.to}`)) return 'filtered';
    if (notPromise.has(`${e.from}>${e.to}`)) return 'dismissed';
    if (teamOf[e.from] && teamKey(teamOf[e.from]) === teamKey(teamOf[e.to])) return 'internal';
    return late[e.to] ? 'late' : 'link';
  };
  return {
    nodes,
    edges: [...edges.values()].map((e) => {
      const strands = e.strands.length ? strandsByStatus(e.id, e.strands)
        : [{ id: e.id, status: bare(e), count: 0, urgency: null }];
      return { ...e, strands, total: e.strands.length, status: strands[0].status,
        troubled: e.strands.filter((x) => ['critical', 'breached', 'at_risk'].includes(x.status)).length,
        hotLevel: hottest(e.strands.map((x) => x.urgency?.level ?? 'none')) };
    }),
  };
}

// ---------- layout ----------

// The edges that close a cycle (A -> B -> ... -> A), found by a depth-first search that starts from
// the nodes nothing points at. Laying out without them keeps every column assignment finite; they
// are drawn afterwards as backward arrows. (Without this, a single cycle pushed boxes into far-away
// columns and made the map thousands of pixels wide.)
function cycleEdges(nodes, edges) {
  const out = {};
  for (const e of edges) (out[e.from] ??= []).push(e);
  const hasIncoming = new Set(edges.map((e) => e.to));
  const order = [...nodes.filter((n) => !hasIncoming.has(n.id)), ...nodes.filter((n) => hasIncoming.has(n.id))];
  const state = {};   // undefined = unseen, 1 = on the current path, 2 = finished
  const closing = new Set();
  const visit = (id) => {
    state[id] = 1;
    for (const e of out[id] ?? []) {
      if (state[e.to] === 1) closing.add(e);          // points back into the current path: closes a cycle
      else if (!state[e.to]) visit(e.to);
    }
    state[id] = 2;
  };
  for (const n of order) if (!state[n.id]) visit(n.id);
  return closing;
}

// Column of each node: longest path from a source, over the edges that close no cycle. Then nodes
// that nothing points at move right, next to the first node they feed, so their arrows stay short.
function layers(nodes, edges) {
  const closing = cycleEdges(nodes, edges);
  const dag = edges.filter((e) => !closing.has(e));
  const layer = Object.fromEntries(nodes.map((n) => [n.id, 0]));
  for (let i = 0; i < nodes.length; i += 1) {
    let changed = false;
    for (const e of dag) {
      if (layer[e.from] + 1 > layer[e.to]) { layer[e.to] = layer[e.from] + 1; changed = true; }
    }
    if (!changed) break;
  }
  const hasIncoming = new Set(dag.map((e) => e.to));
  for (const n of nodes) {
    if (hasIncoming.has(n.id)) continue;
    const next = dag.filter((e) => e.from === n.id).map((e) => layer[e.to]);
    if (next.length) layer[n.id] = Math.max(0, Math.min(...next) - 1);
  }
  return layer;
}

// SVG path through points, straight segments with rounded corners of radius r.
export function roundedPath(points, r) {
  const p = points.filter((pt, i) => i === 0 || pt[0] !== points[i - 1][0] || pt[1] !== points[i - 1][1]);
  let d = `M${p[0][0]},${p[0][1]}`;
  for (let i = 1; i < p.length - 1; i += 1) {
    const [x0, y0] = p[i - 1]; const [x1, y1] = p[i]; const [x2, y2] = p[i + 1];
    const l1 = Math.hypot(x1 - x0, y1 - y0); const l2 = Math.hypot(x2 - x1, y2 - y1);
    const k = Math.min(r, l1 / 2, l2 / 2);
    if (!k) { d += ` L${x1},${y1}`; continue; }
    const a = [x1 - ((x1 - x0) / l1) * k, y1 - ((y1 - y0) / l1) * k];
    const b = [x1 + ((x2 - x1) / l2) * k, y1 + ((y2 - y1) / l2) * k];
    d += ` L${a[0]},${a[1]} Q${x1},${y1} ${b[0]},${b[1]}`;
  }
  const last = p[p.length - 1];
  return `${d} L${last[0]},${last[1]}`;
}
const round = (v) => Math.round(v * 10) / 10;

// Inside a loop frame: padding, title band, vertical gap between members, side channel width.
// The title band is tall enough that the arrow closing the loop crosses below the title text.
const LOOP = { pad: 12, title: 46, gap: 36, gutter: 12, step: 6 };

// Positions every node and routes every strand. Nodes may carry their own w/h.
//
// Loops (promises that go round in a circle, A -> B -> C -> A) are laid out as one unit: a framed
// group whose members are stacked top to bottom in loop order. Arrows from one member to the next
// are short vertical arrows; every other arrow inside the loop (the one that closes it, for example)
// leaves the right side of its box, runs up or down a channel inside the frame, crosses in the gap
// just above its target and enters the target's left side. The groups are returned in `groups`, and
// every member node carries `loop` (its group id).
export function layoutGraph({ nodes, edges }, opts = {}) {
  const g = { ...GEOMETRY, ...opts };
  if (!nodes.length) return { nodes: [], edges: [], groups: [], width: 0, height: 0 };
  const ids = new Set(nodes.map((n) => n.id));
  const all = edges.filter((e) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to);
  const strandsOf = (e) => (e.strands?.length ? e.strands : [{ id: e.id, status: e.status }]).slice(0, g.maxStrands);
  const byId = Object.fromEntries(nodes.map((n) => [n.id, n]));

  // 0. loops become single units ("rep" maps a node to its unit: itself, or its loop)
  const loops = loopsOf([...ids], all).map((members, i) => ({ id: `loop:${i}`, members }));
  const rep = Object.fromEntries([...ids].map((id) => [id, id]));
  for (const lp of loops) for (const m of lp.members) rep[m] = lp.id;
  const inner = all.filter((e) => rep[e.from] === rep[e.to]);
  const outer = all.filter((e) => rep[e.from] !== rep[e.to]);
  const units = [...nodes.filter((n) => rep[n.id] === n.id).map((n) => ({ id: n.id, name: n.name })),
    ...loops.map((lp) => ({ id: lp.id, name: byId[lp.members[0]].name }))];
  const layer = layers(units, outer.map((e) => ({ id: e.id, from: rep[e.from], to: rep[e.to] })));
  const forward = outer.filter((e) => layer[rep[e.to]] > layer[rep[e.from]]);
  const back = outer.filter((e) => layer[rep[e.to]] <= layer[rep[e.from]]);   // normally none: loops are grouped

  // 1. items: boxes, loop frames, and lane slots for arrows that skip columns
  const item = {};
  for (const n of nodes) item[n.id] = { ...n, virtual: false, w: n.w ?? g.nodeW, h: n.h ?? g.nodeH };
  for (const lp of loops) {
    const at = Object.fromEntries(lp.members.map((m, i) => [m, i]));
    const mine = inner.filter((e) => at[e.from] !== undefined);
    lp.down = mine.filter((e) => at[e.to] === at[e.from] + 1);        // to the next member: straight down
    lp.side = mine.filter((e) => at[e.to] !== at[e.from] + 1);        // anything else: through the side channels
    const channels = lp.side.reduce((s, e) => s + strandsOf(e).length, 0);
    lp.gutter = LOOP.gutter + channels * LOOP.step;
    lp.mw = Math.max(...lp.members.map((m) => item[m].w));
    item[lp.id] = { id: lp.id, name: byId[lp.members[0]].name, virtual: false, isLoop: true,
      w: lp.mw + 2 * (lp.gutter + LOOP.pad),
      h: LOOP.title + LOOP.pad + lp.members.reduce((s, m) => s + item[m].h, 0) + (lp.members.length - 1) * LOOP.gap };
  }
  const cols = [];
  for (const u of [...units].sort((a, b) => a.name.localeCompare(b.name))) {
    const it = item[u.id]; it.layer = layer[u.id]; (cols[it.layer] ??= []).push(it);
  }
  const chain = {};
  for (const e of forward) {
    const ch = [rep[e.from]];
    for (let l = layer[rep[e.from]] + 1; l < layer[rep[e.to]]; l += 1) {
      const id = `lane:${e.id}:${l}`;
      const it = { id, layer: l, virtual: true, w: 0, h: Math.max(1, strandsOf(e).length) * g.strandGap };
      item[id] = it; (cols[l] ??= []).push(it); ch.push(id);
    }
    ch.push(rep[e.to]);
    chain[e.id] = ch;
  }
  for (let l = 0; l < cols.length; l += 1) cols[l] ??= [];

  // 2. reduce crossings: alternate sweeps by average neighbour position
  const preds = {}; const succs = {};
  for (const ch of Object.values(chain)) {
    for (let i = 0; i < ch.length - 1; i += 1) { (succs[ch[i]] ??= []).push(ch[i + 1]); (preds[ch[i + 1]] ??= []).push(ch[i]); }
  }
  const pos = {};
  const reindex = (c) => c.forEach((it, i) => { pos[it.id] = i; });
  cols.forEach(reindex);
  for (let sweep = 0; sweep < 8; sweep += 1) {
    const down = sweep % 2 === 0;
    const order = cols.map((_, i) => (down ? i : cols.length - 1 - i));
    for (const ci of order) {
      const nb = down ? preds : succs;
      const score = new Map(cols[ci].map((it) => {
        const list = nb[it.id];
        return [it.id, list?.length ? list.reduce((s, x) => s + pos[x], 0) / list.length : pos[it.id]];
      }));
      cols[ci].sort((a, b) => score.get(a.id) - score.get(b.id));
      reindex(cols[ci]);
    }
  }

  // 3. coordinates: columns side by side, evenly spaced; inside a column the boxes, loop frames and
  // lane slots are stacked with equal gaps, and every column is centred on the same middle line.
  const colW = cols.map((c) => Math.max(g.nodeW, ...c.filter((it) => !it.virtual).map((it) => it.w)));
  const colX = []; let x = g.pad;
  for (let l = 0; l < cols.length; l += 1) { colX[l] = x; x += colW[l] + g.colGap; }
  const gapOf = (it) => (it.virtual ? g.laneGap : g.rowGap);
  const colHeight = cols.map((c) => c.reduce((h, it, i) => h + it.h + (i ? gapOf(it) : 0), 0));
  const tallest = Math.max(...colHeight);
  cols.forEach((c, l) => {
    let y = g.pad + (tallest - colHeight[l]) / 2;
    c.forEach((it, i) => {
      if (i) y += gapOf(it);
      it.y = y;
      it.x = it.virtual ? colX[l] : colX[l] + (colW[l] - it.w) / 2;
      it.xl = colX[l]; it.xr = colX[l] + colW[l];   // a lane runs across the whole column
      y += it.h;
    });
  });
  // members inside their loop frame, top to bottom in loop order
  for (const lp of loops) {
    const frame = item[lp.id];
    lp.left = frame.x + LOOP.pad + lp.gutter;                    // left edge of the member column
    let y = frame.y + LOOP.title;
    for (const m of lp.members) {
      const it = item[m];
      it.x = lp.left + (lp.mw - it.w) / 2; it.y = y; it.layer = frame.layer;
      y += it.h + LOOP.gap;
    }
  }
  const centre = (id) => item[id].y + item[id].h / 2;

  // 4. ports: each strand gets its own slot on the box side, ordered by the far end's height
  // (arrows inside a loop: leaving at the bottom of the right side, arriving at the top of the left).
  // A side with n arrows is cut into n equal slices; each arrow attaches at the middle of its slice,
  // and the slice is painted in the arrow's colour, so edge colours line up with the arrows.
  const outPorts = {}; const inPorts = {};
  const refsOf = (list, outToward, inToward) => list.flatMap((e) => strandsOf(e).map((s, si) => {
    const ref = { e, s, si, n: strandsOf(e).length };
    (outPorts[e.from] ??= []).push({ ref, toward: outToward(e) + si });
    (inPorts[e.to] ??= []).push({ ref, toward: inToward(e) + si });
    return ref;
  }));
  const strandRefs = refsOf(forward, (e) => centre(chain[e.id][1]), (e) => centre(chain[e.id][chain[e.id].length - 2]));
  const sideRefs = refsOf(loops.flatMap((lp) => lp.side), () => 1e9, () => -1e9);
  const backRefs = refsOf(back, () => 2e9, () => 2e9);
  const segs = {};   // node id -> { left: [...], right: [...] } of { status, y0, y1 }
  const assign = (ports, side, edgeSide) => {
    for (const [id, list] of Object.entries(ports)) {
      const box = item[id];
      const slice = box.h / list.length;
      const out = ((segs[id] ??= { left: [], right: [] })[edgeSide] = []);
      list.sort((a, b) => a.toward - b.toward).forEach((p, i) => {
        p.ref[side] = box.y + slice * (i + 0.5);
        out.push({ status: p.ref.s.status, y0: round(box.y + slice * i), y1: round(box.y + slice * (i + 1)) });
      });
    }
  };
  assign(outPorts, 'outY', 'right'); assign(inPorts, 'inY', 'left');

  // 5. routes
  const routed = new Map();
  const put = (e, si, strand) => {
    strand.points = strand.points.map(([px, py]) => [round(px), round(py)]);
    strand.path = roundedPath(strand.points, g.corner);
    if (!routed.has(e.id)) routed.set(e.id, { e, strands: [] });
    routed.get(e.id).strands[si] = strand;
  };
  // between columns: a short stub out of the box (or out of its loop frame), lanes, a stub in
  const exitX = (id) => (rep[id] !== id ? item[rep[id]].x + item[rep[id]].w + g.stub / 2 : item[id].x + item[id].w + g.stub);
  const entryX = (id) => (rep[id] !== id ? item[rep[id]].x - g.stub / 2 : item[id].x - g.stub);
  for (const ref of strandRefs) {
    const { e, si, n } = ref;
    const a = item[e.from]; const b = item[e.to];
    const pts = [[a.x + a.w, ref.outY], [exitX(e.from), ref.outY]];
    for (const id of chain[e.id].slice(1, -1)) {
      const lane = item[id];
      const y = lane.y + g.strandGap * (si + 0.5) - (n * g.strandGap - lane.h) / 2;
      pts.push([lane.xl, y], [lane.xr, y]);
    }
    pts.push([entryX(e.to), ref.inY], [b.x, ref.inY]);
    put(e, si, { ...ref.s, points: pts });
  }
  // inside loops
  for (const lp of loops) {
    for (const e of lp.down) {
      const a = item[e.from]; const b = item[e.to]; const list = strandsOf(e);
      list.forEach((s, si) => {
        const px = a.x + a.w / 2 + (si - (list.length - 1) / 2) * g.strandGap * 1.5;
        put(e, si, { ...s, loop: lp.id, points: [[px, a.y + a.h], [px, b.y]] });
      });
    }
    let k = 0;
    for (const ref of sideRefs.filter((r) => lp.side.includes(r.e))) {
      const a = item[ref.e.from]; const b = item[ref.e.to];
      const gxR = lp.left + lp.mw + 7 + k * LOOP.step;
      const gxL = lp.left - 7 - k * LOOP.step;
      const gapY = b.y - 10 - k * 3;
      put(ref.e, ref.si, { ...ref.s, loop: lp.id,
        points: [[a.x + a.w, ref.outY], [gxR, ref.outY], [gxR, gapY], [gxL, gapY], [gxL, ref.inY], [b.x, ref.inY]] });
      k += 1;
    }
  }
  // (safety net) backward arrows between units: along a channel under the drawing
  let channel = g.pad + tallest + 18;
  back.forEach((e, bi) => {
    const a = item[e.from]; const b = item[e.to];
    backRefs.filter((r) => r.e === e).forEach((ref) => {
      const y = channel + ref.si * g.strandGap;
      const gx1 = a.x + a.w + g.colGap * 0.25 + bi * 6 + ref.si * 3;
      const gx2 = b.x - g.colGap * 0.25 - bi * 6 - ref.si * 3;
      put(e, ref.si, { ...ref.s, back: true, points: [[a.x + a.w, ref.outY], [gx1, ref.outY], [gx1, y], [gx2, y], [gx2, ref.inY], [b.x, ref.inY]] });
    });
    channel += strandsOf(e).length * g.strandGap + 6;
  });

  // count label: on the middle of the longest segment of each strand (drawn only when count > 1)
  const labelAt = (pts) => {
    let best = 0; let at = [pts[0][0], pts[0][1]];
    for (let i = 1; i < pts.length; i += 1) {
      const len = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      if (len > best) { best = len; at = [(pts[i][0] + pts[i - 1][0]) / 2, (pts[i][1] + pts[i - 1][1]) / 2]; }
    }
    return { labelX: round(at[0]), labelY: round(at[1]) };
  };
  const laidEdges = all.filter((e) => routed.has(e.id)).map((e) => {
    const strands = routed.get(e.id).strands.filter(Boolean).map((st) => ({ ...st, ...labelAt(st.points) }));
    const extra = (e.strands?.length ?? 1) - strands.length;
    const loop = rep[e.from] === rep[e.to] && rep[e.from] !== e.from ? rep[e.from] : null;
    return { ...e, strands, extra: Math.max(0, extra), path: strands[0].path, back: Boolean(strands[0].back), loop };
  });

  const groups = loops.map((lp) => {
    const f = item[lp.id];
    const names = lp.members.map((m) => byId[m].name);
    return { id: lp.id, members: lp.members, names, title: [...names, names[0]].join(' → '),
      x: round(f.x), y: round(f.y), w: f.w, h: round(f.h) };
  });
  const width = x - g.colGap + g.pad;
  const height = Math.max(channel, g.pad + tallest) + g.pad;
  return {
    nodes: nodes.map((n) => {
      const it = item[n.id];
      return { ...n, x: round(it.x), y: round(it.y), w: it.w, h: it.h, layer: it.layer,
        loop: rep[n.id] !== n.id ? rep[n.id] : null, leftSegs: segs[n.id]?.left ?? [], rightSegs: segs[n.id]?.right ?? [] };
    }),
    edges: laidEdges, groups, width: round(width), height: round(height),
  };
}
