// Layout for the visual dependency map: teams as boxes, promises as arrows (provider -> waiting team).
// Pure functions (no DOM, no Forge calls): the UI Kit page builds the model, the map frame draws it,
// and the layout is unit-tested.
//
// Layout: a left-to-right layered graph. A team's column is the length of the longest chain of
// promises that ends at it, so providers sit left of the teams waiting on them. Cycles (A owes B,
// B owes A) are cut by capping the relaxation, and their back arrows are drawn as loops below.

import { buildTeamMap } from './teams.js';

// Worst first: an arrow takes the colour of its most troubled commitment.
export const SEVERITY = ['breached', 'at_risk', 'unknown', 'proposed', 'on_track', 'delivered'];
export const worstStatus = (counts) => SEVERITY.find((s) => (counts?.[s] ?? 0) > 0) ?? 'unknown';

export const GEOMETRY = Object.freeze({ nodeW: 170, nodeH: 56, colGap: 130, rowGap: 40, pad: 24, strandGap: 9, maxStrands: 6 });

const HOT = ['high', 'critical'];
const URGENCY_RANK = { none: 0, low: 1, medium: 2, high: 3, critical: 4 };
const hottest = (levels) => levels.reduce((a, b) => ((URGENCY_RANK[b] ?? 0) > (URGENCY_RANK[a] ?? 0) ? b : a), 'none');

// Builds the graph model from commitments (already filtered by the page).
export function graphModel(commitments) {
  const map = buildTeamMap(commitments);
  // High and critical promises a team owes, so the map can flag the team.
  const hotByTeam = {};
  for (const e of map.edges) {
    for (const c of e.commitments) {
      const level = c.urgency?.level;
      if (HOT.includes(level)) (hotByTeam[e.from.trim().toLowerCase()] ??= []).push(level);
    }
  }
  const nodes = map.teams.map((t) => ({
    id: t.key, name: t.name,
    owes: t.owes.total, owesTroubled: t.owes.at_risk + t.owes.breached,
    owed: t.owed.total, owedTroubled: t.owed.at_risk + t.owed.breached,
    status: worstStatus(t.owes.total ? t.owes : t.owed), maxUrgency: t.maxUrgency,
    hot: (hotByTeam[t.key] ?? []).length, hotLevel: hottest(hotByTeam[t.key] ?? []),
  }));
  const keyOf = (name) => map.teams.find((t) => t.name === name)?.key ?? String(name).trim().toLowerCase();
  const edges = map.edges.map((e) => ({
    id: e.key, from: keyOf(e.from), to: keyOf(e.to), fromName: e.from, toName: e.to,
    total: e.counts.total, troubled: e.counts.at_risk + e.counts.breached, counts: e.counts,
    status: worstStatus(e.counts), nextDue: e.nextDue, mostUrgent: e.mostUrgent,
    hotLevel: hottest(e.commitments.map((c) => c.urgency?.level ?? 'none')),
    // One strand per commitment, most troubled first, so parallel promises show as parallel arrows.
    strands: [...e.commitments]
      .sort((a, b) => SEVERITY.indexOf(a.status) - SEVERITY.indexOf(b.status) || (b.urgency?.score ?? 0) - (a.urgency?.score ?? 0))
      .map((c) => ({ id: c.id, status: c.status, urgency: c.urgency ?? null, statement: c.statement,
        deliverableIssueKey: c.deliverableIssueKey, committedDate: c.committedDate })),
  }));
  return { nodes, edges };
}

// Longest-path layering, capped so that cycles terminate.
function layers(nodes, edges) {
  const layer = Object.fromEntries(nodes.map((n) => [n.id, 0]));
  for (let i = 0; i < nodes.length; i += 1) {
    let changed = false;
    for (const e of edges) {
      if (e.from === e.to || layer[e.from] === undefined || layer[e.to] === undefined) continue;
      const want = layer[e.from] + 1;
      if (want > layer[e.to] && want < nodes.length) { layer[e.to] = want; changed = true; }
    }
    if (!changed) break;
  }
  return layer;
}

// Positions every node and computes an SVG path for every edge.
export function layoutGraph({ nodes, edges }, g = GEOMETRY) {
  if (!nodes.length) return { nodes: [], edges: [], width: 0, height: 0 };
  const layer = layers(nodes, edges);
  const columns = [];
  for (const n of nodes) (columns[layer[n.id]] ??= []).push(n);

  // Order each column by the average row of its providers (fewer crossings), then by name.
  const row = {};
  columns.forEach((col, ci) => {
    const score = (n) => {
      const ups = edges.filter((e) => e.to === n.id && layer[e.from] < ci).map((e) => row[e.from]);
      return ups.length ? ups.reduce((a, b) => a + b, 0) / ups.length : Number.MAX_SAFE_INTEGER;
    };
    col.sort((a, b) => score(a) - score(b) || a.name.localeCompare(b.name));
    col.forEach((n, ri) => { row[n.id] = ri; });
  });

  const rows = Math.max(...columns.map((c) => c?.length ?? 0));
  const height = g.pad * 2 + rows * g.nodeH + (rows - 1) * g.rowGap + 40 + g.maxStrands * g.strandGap;   // room for loop arrows
  const width = g.pad * 2 + columns.length * g.nodeW + (columns.length - 1) * g.colGap;
  const placed = {};
  columns.forEach((col, ci) => {
    const colHeight = col.length * g.nodeH + (col.length - 1) * g.rowGap;
    const top = g.pad + ((rows * g.nodeH + (rows - 1) * g.rowGap) - colHeight) / 2;   // centre short columns
    col.forEach((n, ri) => {
      placed[n.id] = { ...n, x: g.pad + ci * (g.nodeW + g.colGap), y: top + ri * (g.nodeH + g.rowGap),
        w: g.nodeW, h: g.nodeH, layer: ci };
    });
  });

  // Several arrows between the same columns would overlap; spread their end points a little.
  const fan = (id, list) => { const i = list.indexOf(id); return (i - (list.length - 1) / 2) * 8; };
  const outs = {}; const ins = {};
  for (const e of edges) { (outs[e.from] ??= []).push(e.id); (ins[e.to] ??= []).push(e.id); }

  const laidEdges = edges.filter((e) => placed[e.from] && placed[e.to]).map((e) => {
    const a = placed[e.from]; const b = placed[e.to];
    const strands = (e.strands ?? [{ id: e.id, status: e.status }]);
    const shown = strands.slice(0, g.maxStrands);
    const extra = strands.length - shown.length;
    const off = (i) => (i - (shown.length - 1) / 2) * g.strandGap;   // spread parallel arrows
    if (b.layer > a.layer) {   // forward: right side of the provider to the left side of the waiting team
      const x1 = a.x + a.w; const y1 = a.y + a.h / 2 + fan(e.id, outs[e.from]);
      const x2 = b.x; const y2 = b.y + b.h / 2 + fan(e.id, ins[e.to]);
      const dx = Math.max(40, (x2 - x1) / 2);
      const paths = shown.map((s, i) => {
        const o = off(i);
        return { ...s, path: `M${x1},${y1 + o} C${x1 + dx},${y1 + o * 1.8} ${x2 - dx},${y2 + o * 1.8} ${x2},${y2 + o}` };
      });
      return { ...e, strands: paths, extra, path: paths[0].path,
        labelX: (x1 + x2) / 2, labelY: (y1 + y2) / 2 + off(0) * 1.8 - 12, back: false };
    }
    // backward or same column (a cycle, or a team promising itself): loops under both boxes
    const x1 = a.x + a.w / 2 + 12; const y1 = a.y + a.h;
    const x2 = b.x + b.w / 2 - 12; const y2 = b.y + b.h;
    const paths = shown.map((s, i) => {
      const drop = Math.max(y1, y2) + 30 + i * g.strandGap;
      return { ...s, path: `M${x1 + i * 4},${y1} C${x1 + i * 4},${drop} ${x2 - i * 4},${drop} ${x2 - i * 4},${y2}` };
    });
    const drop = Math.max(y1, y2) + 30 + (shown.length - 1) * g.strandGap;
    return { ...e, strands: paths, extra, path: paths[0].path, labelX: (x1 + x2) / 2, labelY: drop + 4, back: true };
  });

  return { nodes: Object.values(placed), edges: laidEdges, width, height };
}
