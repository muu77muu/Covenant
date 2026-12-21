// Layout for the two visual maps, drawn by resources/depgraph inside a UI Kit Frame:
//   team map: teams as boxes, one arrow per promise (providing team -> waiting team)
//   task map: Jira tasks as boxes, one arrow per Blocks link; links that carry a promise between
//             teams are coloured by that promise
// Pure functions (no DOM, no Forge calls): the page builds the model, the frame only draws it, and
// the layout is unit-tested.
//
// How the layout works (a simplified "layered" graph drawing):
//  1. Columns. A box's column is the length of the longest chain of arrows that ends at it, so
//     arrows run left to right. Cycles are cut by capping that count.
//  2. Lanes. An arrow that skips columns gets an invisible "lane" slot in every column it crosses,
//     so it travels between the boxes instead of underneath them.
//  3. Order. Boxes and lanes in each column are reordered a few times by the average position of
//     their neighbours, which removes most crossings.
//  4. Ports. Every arrow gets its own entry and exit point on a box side, ordered by where it comes
//     from or goes to, so arrows never overlap where they touch a box.
//  5. Routing. Straight segments with small rounded corners, and a short horizontal stub at each end
//     so arrowheads meet boxes square on. Arrows that point backwards (cycles) run along a channel
//     under the drawing, through the gaps between columns.

import { buildTeamMap, statusOf, teamsOf, teamSlug } from './teams.js';

// Worst first: an arrow takes the colour of its most troubled commitment.
export const SEVERITY = ['breached', 'at_risk', 'unknown', 'proposed', 'on_track', 'delivered'];
export const worstStatus = (counts) => SEVERITY.find((s) => (counts?.[s] ?? 0) > 0) ?? 'unknown';

export const GEOMETRY = Object.freeze({
  nodeW: 180, nodeH: 56, colGap: 120, rowGap: 30, laneGap: 10, pad: 24, strandGap: 8, maxStrands: 6, stub: 14, corner: 8,
});

const HOT = ['high', 'critical'];
const URGENCY_RANK = { none: 0, low: 1, medium: 2, high: 3, critical: 4 };
const hottest = (levels) => levels.reduce((a, b) => ((URGENCY_RANK[b] ?? 0) > (URGENCY_RANK[a] ?? 0) ? b : a), 'none');
const bySeverity = (a, b) => SEVERITY.indexOf(a.status) - SEVERITY.indexOf(b.status) || (b.urgency?.score ?? 0) - (a.urgency?.score ?? 0);
const shorten = (s, n) => (s && s.length > n ? `${s.slice(0, n - 1)}…` : s ?? '');

// Status mix of a set of promises, worst first, as [[status, count]]: drawn as the coloured
// segments on a box's edges (left = promises it makes or delivers, right = promises it waits on).
const mixOf = (statuses) => SEVERITY.map((st) => [st, statuses.filter((x) => x === st).length]).filter(([, n]) => n);
const countsMix = (counts) => SEVERITY.map((st) => [st, counts?.[st] ?? 0]).filter(([, n]) => n);

// Several promises on one arrow are drawn as a single line: coloured by the worst of them, bold if
// any is high or critical, with the promises listed in its tooltip.
function mergeStrands(id, list) {
  const sorted = [...list].sort(bySeverity);
  const levels = sorted.map((c) => c.urgency?.level ?? 'none');
  const top = sorted[0];
  return [{ id, status: top.status, urgency: { level: hottest(levels), score: Math.max(...sorted.map((c) => c.urgency?.score ?? 0)) },
    promises: sorted.map((c) => ({ id: c.id, status: c.status, statement: c.statement, deliverableIssueKey: c.deliverableIssueKey,
      committedDate: c.committedDate, urgency: c.urgency ?? null, teams: c.teams })) }];
}

// ---------- models ----------

// Team map model from commitments (already filtered by the page).
export function graphModel(commitments) {
  const map = buildTeamMap(commitments);
  const hotByTeam = {};
  for (const e of map.edges) {
    for (const c of e.commitments) {
      if (HOT.includes(c.urgency?.level)) (hotByTeam[e.from.trim().toLowerCase()] ??= []).push(c.urgency.level);
    }
  }
  const nodes = map.teams.map((t) => {
    const owesTroubled = t.owes.at_risk + t.owes.breached;
    return {
      id: t.key, name: t.name, kind: 'team',
      owes: t.owes.total, owesTroubled, owed: t.owed.total, owedTroubled: t.owed.at_risk + t.owed.breached,
      status: worstStatus(t.owes.total ? t.owes : t.owed),
      leftMix: countsMix(t.owes), rightMix: countsMix(t.owed),
      hot: (hotByTeam[t.key] ?? []).length, hotLevel: hottest(hotByTeam[t.key] ?? []),
      lines: [
        { text: shorten(t.name, 22), cls: 'name' },
        { text: shorten(`owes ${t.owes.total}${owesTroubled ? ` (${owesTroubled} at risk)` : ''} · waits on ${t.owed.total}`, 32), cls: 'sub' },
      ],
    };
  });
  const keyOf = (name) => map.teams.find((t) => t.name === name)?.key ?? String(name).trim().toLowerCase();
  const edges = map.edges.map((e) => ({
    id: e.key, from: keyOf(e.from), to: keyOf(e.to), fromName: e.from, toName: e.to,
    total: e.counts.total, troubled: e.counts.at_risk + e.counts.breached, counts: e.counts,
    status: worstStatus(e.counts), nextDue: e.nextDue, mostUrgent: e.mostUrgent,
    hotLevel: hottest(e.commitments.map((c) => c.urgency?.level ?? 'none')),
    strands: mergeStrands(e.key, e.commitments),
  }));
  return { nodes, edges };
}

// The team a task belongs to: Jira's Team field, else a "team-<name>" label matching a known team,
// else the providing team of a commitment it delivers.
export function teamOfTask(key, task, commitments, knownTeams) {
  if (task?.team) return task.team;
  const labels = new Set(task?.labels ?? []);
  const byLabel = knownTeams.find((t) => labels.has(`team-${teamSlug(t)}`));
  if (byLabel) return byLabel;
  const c = commitments.find((x) => x.deliverableIssueKey === key);
  return c ? teamsOf(c).provider.name : null;
}

// Task map model.
//   commitments: filtered commitments; their deliverables and waiting issues are the tasks shown
//   tasks: { [key]: { summary, dueDate, status, resolved, blocks: [key], team, labels } } from Jira
export function taskModel(commitments, tasks, today) {
  const keys = new Set(Object.keys(tasks));
  const knownTeams = [...new Set(commitments.flatMap((c) => { const t = teamsOf(c); return [t.provider.name, t.recipient.name]; }))];
  // How late each task will finish, from the risk engine's downstream impact.
  const late = {};
  for (const c of commitments) for (const i of c.impact ?? []) if ((i.days ?? 0) > 0) late[i.issueKey] = Math.max(late[i.issueKey] ?? 0, i.days);
  const delivering = (k) => commitments.filter((c) => c.deliverableIssueKey === k);

  const nodes = [...keys].map((k) => {
    const t = tasks[k];
    const own = delivering(k);
    const levels = own.map((c) => c.urgency?.level ?? 'none');
    const overdue = t.dueDate && !t.resolved && t.dueDate < today;
    const lateBy = late[k] ?? 0;
    const status = own.length ? worstStatus(Object.fromEntries(own.map((c) => [statusOf(c), 1])))
      : t.resolved ? 'delivered' : (lateBy || overdue) ? 'at_risk' : 'task';
    const team = teamOfTask(k, t, commitments, knownTeams);
    return {
      id: k, name: k, kind: 'task', w: 200, h: 62, status, team, summary: t.summary, dueDate: t.dueDate,
      leftMix: mixOf(own.map(statusOf)),
      rightMix: mixOf(commitments.filter((c) => (c.dependentIssueKeys ?? []).includes(k)).map(statusOf)),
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
      edge(c.deliverableIssueKey, d).strands.push({ id: c.id, status: statusOf(c), urgency: c.urgency ?? null,
        statement: c.statement, deliverableIssueKey: c.deliverableIssueKey, committedDate: c.committedDate,
        teams: `${t.provider.name} → ${t.recipient.name}` });
    }
  }
  return {
    nodes,
    edges: [...edges.values()].map((e) => {
      const strands = e.strands.length ? mergeStrands(e.id, e.strands)
        : [{ id: e.id, status: late[e.to] ? 'late' : 'link', urgency: null }];
      return { ...e, strands, total: e.strands.length, status: strands[0].status,
        troubled: e.strands.filter((x) => x.status === 'at_risk' || x.status === 'breached').length,
        hotLevel: hottest(e.strands.map((x) => x.urgency?.level ?? 'none')) };
    }),
  };
}

// ---------- layout ----------

// Longest-path layering, capped so that cycles terminate.
function layers(nodes, edges) {
  const layer = Object.fromEntries(nodes.map((n) => [n.id, 0]));
  for (let i = 0; i < nodes.length; i += 1) {
    let changed = false;
    for (const e of edges) {
      const want = layer[e.from] + 1;
      if (want > layer[e.to] && want < nodes.length) { layer[e.to] = want; changed = true; }
    }
    if (!changed) break;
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

// Positions every node and routes every strand. Nodes may carry their own w/h.
export function layoutGraph({ nodes, edges }, opts = {}) {
  const g = { ...GEOMETRY, ...opts };
  if (!nodes.length) return { nodes: [], edges: [], width: 0, height: 0 };
  const ids = new Set(nodes.map((n) => n.id));
  const all = edges.filter((e) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to);
  const layer = layers(nodes, all);
  const strandsOf = (e) => (e.strands?.length ? e.strands : [{ id: e.id, status: e.status }]).slice(0, g.maxStrands);
  const forward = all.filter((e) => layer[e.to] > layer[e.from]);
  const back = all.filter((e) => layer[e.to] <= layer[e.from]);

  // 1-2. columns of boxes, plus lane slots for arrows that skip columns
  const cols = [];
  const item = {};
  for (const n of [...nodes].sort((a, b) => a.name.localeCompare(b.name))) {
    const it = { ...n, layer: layer[n.id], virtual: false, w: n.w ?? g.nodeW, h: n.h ?? g.nodeH };
    item[n.id] = it; (cols[it.layer] ??= []).push(it);
  }
  const chain = {};
  for (const e of forward) {
    const ch = [e.from];
    for (let l = layer[e.from] + 1; l < layer[e.to]; l += 1) {
      const id = `lane:${e.id}:${l}`;
      const it = { id, layer: l, virtual: true, w: 0, h: Math.max(1, strandsOf(e).length) * g.strandGap };
      item[id] = it; (cols[l] ??= []).push(it); ch.push(id);
    }
    ch.push(e.to);
    chain[e.id] = ch;
  }
  for (let l = 0; l < cols.length; l += 1) cols[l] ??= [];

  // 3. reduce crossings: alternate sweeps by average neighbour position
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

  // coordinates: columns side by side, each column stacked and centred vertically
  const colW = cols.map((c) => Math.max(g.nodeW, ...c.filter((it) => !it.virtual).map((it) => it.w)));
  const colX = []; let x = g.pad;
  for (let l = 0; l < cols.length; l += 1) { colX[l] = x; x += colW[l] + g.colGap; }
  const gapOf = (it) => (it.virtual ? g.laneGap : g.rowGap);
  cols.forEach((c, l) => {
    let y = 0;
    c.forEach((it, i) => {
      if (i) y += gapOf(it);
      it.y = y;
      it.x = it.virtual ? colX[l] : colX[l] + (colW[l] - it.w) / 2;
      it.xl = colX[l]; it.xr = colX[l] + colW[l];   // a lane runs across the whole column
      y += it.h;
    });
  });

  // Straighten: move each box (and lane) toward the average height of what it connects to, keeping
  // the order and spacing within its column. Each column is solved exactly with isotonic regression
  // ("pool adjacent violators"): minimise the squared distance to the wished-for heights while
  // keeping every item below the one above it.
  const centre = (id) => item[id].y + item[id].h / 2;
  const place = (c, wish) => {
    const offset = []; let acc = 0;
    c.forEach((it, i) => { if (i) acc += c[i - 1].h + gapOf(it); offset[i] = acc; });
    const blocks = [];   // each block: { sum, n } of target values that must share one z
    c.forEach((it, i) => {
      blocks.push({ sum: wish[i] - offset[i], n: 1 });
      while (blocks.length > 1 && blocks[blocks.length - 2].sum / blocks[blocks.length - 2].n > blocks[blocks.length - 1].sum / blocks[blocks.length - 1].n) {
        const b = blocks.pop(); blocks[blocks.length - 1].sum += b.sum; blocks[blocks.length - 1].n += b.n;
      }
    });
    let i = 0;
    for (const b of blocks) for (let k = 0; k < b.n; k += 1, i += 1) c[i].y = b.sum / b.n + offset[i];
  };
  for (let sweep = 0; sweep < 10; sweep += 1) {
    const down = sweep % 2 === 0;
    const order = cols.map((_, i) => (down ? i : cols.length - 1 - i));
    for (const ci of order) {
      const c = cols[ci];
      if (!c.length) continue;
      const nb = down ? preds : succs;
      const wish = c.map((it) => {
        const list = [...(nb[it.id] ?? []), ...(sweep > 3 ? ((down ? succs : preds)[it.id] ?? []) : [])];
        return list.length ? list.reduce((s, id) => s + centre(id), 0) / list.length - it.h / 2 : it.y;
      });
      place(c, wish);
    }
  }
  const top = Math.min(...cols.flat().map((it) => it.y));
  for (const it of cols.flat()) it.y += g.pad - top;
  const tallest = Math.max(...cols.flat().map((it) => it.y + it.h)) - g.pad;

  // 4. ports: each strand gets its own slot on the box side, ordered by the far end's height
  const outPorts = {}; const inPorts = {};
  const strandRefs = [];
  for (const e of forward) {
    const ch = chain[e.id];
    strandsOf(e).forEach((s, si) => {
      const ref = { e, s, si, n: strandsOf(e).length };
      strandRefs.push(ref);
      (outPorts[e.from] ??= []).push({ ref, toward: item[ch[1]].y + si });
      (inPorts[e.to] ??= []).push({ ref, toward: item[ch[ch.length - 2]].y + si });
    });
  }
  const assign = (ports, side) => {
    for (const [id, list] of Object.entries(ports)) {
      const box = item[id];
      list.sort((a, b) => a.toward - b.toward).forEach((p, i) => {
        p.ref[side] = box.y + (box.h * (i + 1)) / (list.length + 1);
      });
    }
  };
  assign(outPorts, 'outY'); assign(inPorts, 'inY');

  // 5. routes
  const routed = new Map();
  for (const ref of strandRefs) {
    const { e, si, n } = ref;
    const ch = chain[e.id];
    const a = item[e.from]; const b = item[e.to];
    const pts = [[a.x + a.w, ref.outY], [a.x + a.w + g.stub, ref.outY]];
    for (const id of ch.slice(1, -1)) {
      const lane = item[id];
      const y = lane.y + g.strandGap * (si + 0.5) - (n * g.strandGap - lane.h) / 2;
      pts.push([lane.xl, y], [lane.xr, y]);
    }
    pts.push([b.x - g.stub, ref.inY], [b.x, ref.inY]);
    const strand = { ...ref.s, points: pts.map(([px, py]) => [round(px), round(py)]) };
    strand.path = roundedPath(strand.points, g.corner);
    if (!routed.has(e.id)) routed.set(e.id, { e, strands: [] });
    routed.get(e.id).strands[si] = strand;
  }

  // backward arrows: out of the right side, down the gap, along a channel below, up the gap before the target
  let channel = g.pad + tallest + 18;
  back.forEach((e, bi) => {
    const a = item[e.from]; const b = item[e.to];
    const strands = strandsOf(e).map((s, si) => {
      const y = channel + si * g.strandGap;
      const sy = a.y + a.h - 8 - si * 4; const ty = b.y + b.h - 8 - si * 4;
      const gx1 = a.xr + g.colGap * 0.25 + bi * 6 + si * 3;
      const gx2 = b.xl - g.colGap * 0.25 - bi * 6 - si * 3;
      const points = [[a.x + a.w, sy], [gx1, sy], [gx1, y], [gx2, y], [gx2, ty], [b.x, ty]].map(([px, py]) => [round(px), round(py)]);
      return { ...s, points, path: roundedPath(points, g.corner), back: true };
    });
    channel += strands.length * g.strandGap + 6;
    routed.set(e.id, { e, strands });
  });

  // label: on the longest segment of the first strand
  const laidEdges = all.filter((e) => routed.has(e.id)).map((e) => {
    const { strands } = routed.get(e.id);
    const pts = strands[0].points;
    let best = 0; let at = [pts[0][0], pts[0][1]];
    for (let i = 1; i < pts.length; i += 1) {
      const len = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      if (len > best) { best = len; at = [(pts[i][0] + pts[i - 1][0]) / 2, (pts[i][1] + pts[i - 1][1]) / 2]; }
    }
    const extra = (e.strands?.length ?? 1) - strands.length;
    return { ...e, strands, extra: Math.max(0, extra), path: strands[0].path, labelX: round(at[0]), labelY: round(at[1] - 9),
      back: Boolean(strands[0].back) };
  });

  const width = x - g.colGap + g.pad;
  const height = Math.max(channel, g.pad + tallest) + g.pad;
  return { nodes: nodes.map((n) => { const it = item[n.id]; return { ...n, x: round(it.x), y: round(it.y), w: it.w, h: it.h, layer: it.layer }; }),
    edges: laidEdges, width: round(width), height: round(height) };
}
