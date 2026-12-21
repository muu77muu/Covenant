// Covenant dependency maps, rendered inside a UI Kit <Frame resource="depgraph" />.
// The page lays the graph out (src/engine/graphLayout.js) and sends it here over the Events API;
// this file only draws it as SVG and reports clicks back. It uses no inline styles or scripts,
// so the Frame needs no relaxed content security policy.
//
// The map always fills the frame (a fixed-size window). It starts fitted to the window; the
// toolbar zooms in and out, and the canvas scrolls when zoomed in. Selecting a box or an arrow
// greys out everything not connected to it; clicking it again, clicking empty space or pressing
// Escape clears the selection.
import { events, view } from '@forge/bridge';

const EVT = {
  ready: 'covenant:map-ready',     // frame -> page: send me the graph
  data: 'covenant:map-data',       // page -> frame: { mode, graph, selected }
  select: 'covenant:map-select',   // frame -> page: { mode, kind: 'node' | 'pair' | 'none', ... }
};

const SVG = 'http://www.w3.org/2000/svg';
const LABEL = { breached: 'Breached', at_risk: 'At risk', unknown: 'Unknown', proposed: 'Awaiting confirmation',
  on_track: 'On track', delivered: 'Delivered', link: 'Blocks link', late: 'Blocks link, task finishes late' };
const ARROW_STATUSES = Object.keys(LABEL);
const root = document.getElementById('map');

let current = {};      // last data received
let zoom = 'fit';      // 'fit' or a scale factor

const el = (name, attrs = {}, parent) => {
  const node = document.createElementNS(SVG, name);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) node.setAttribute(k, String(v));
  if (parent) parent.appendChild(node);
  return node;
};
const html = (tag, cls, parent, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  if (parent) parent.appendChild(node);
  return node;
};
const title = (node, text) => { el('title', {}, node).textContent = text; };
const isHot = (level) => level === 'critical' || level === 'high';
const select = (payload) => events.emit(EVT.select, { mode: current.mode ?? 'teams', ...payload });
const onActivate = (node, fn) => {
  node.addEventListener('click', (ev) => { ev.stopPropagation(); fn(); });
  node.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); fn(); } });
};
document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') select({ kind: 'none' }); });

// ---------- legend and zoom toolbar ----------

const markers = (svg) => {
  const defs = el('defs', {}, svg);
  for (const s of ARROW_STATUSES) {
    // small arrowheads of a fixed size, whatever the line width
    const m = el('marker', { id: `arrow-${s}`, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 6, markerHeight: 6,
      markerUnits: 'userSpaceOnUse', orient: 'auto-start-reverse' }, defs);
    el('path', { d: 'M0,1 L10,5 L0,9 z', class: `arrowhead s-${s}` }, m);
  }
};
const sample = (parent, text, draw) => {
  const item = html('span', 'item', parent);
  const svg = el('svg', { width: 30, height: 14, viewBox: '0 0 30 14', 'aria-hidden': 'true' }, item);
  markers(svg);
  draw(svg);
  html('span', 'text', item, text);
};
const line = (cls, extra = '') => (svg) => el('path', { d: 'M1,7 L24,7', class: `line s-${cls}${extra}`, 'marker-end': `url(#arrow-${cls})` }, svg);

function toolbar(mode) {
  const bar = html('div', 'toolbar', root);
  const legend = html('div', 'legend', bar);
  if (mode === 'tasks') {
    sample(legend, 'A blocks B', line('link'));
    sample(legend, 'B will be late', line('late'));
  }
  sample(legend, 'On track', line('on_track'));
  sample(legend, 'At risk', line('at_risk'));
  sample(legend, 'Breached', line('breached'));
  sample(legend, 'Not confirmed', line('proposed', ' dashed'));
  sample(legend, 'High or critical', line('on_track', ' hot'));
  sample(legend, 'Promises at risk', (svg) => {
    el('circle', { cx: 15, cy: 7, r: 6, class: 'count troubled' }, svg);
  });
  sample(legend, mode === 'tasks' ? 'Urgent deliverable' : 'Owes urgent promises', (svg) => {
    const b = el('g', { class: 'badge u-critical' }, svg); el('circle', { cx: 15, cy: 7, r: 6 }, b);
  });
  sample(legend, mode === 'tasks' ? 'Edges: left = delivers, right = waits on' : 'Edges: left = owes, right = waits on', (svg) => {
    el('rect', { x: 8, y: 1, width: 14, height: 12, rx: 2, class: 'mini-box' }, svg);
    el('rect', { x: 8, y: 1, width: 3, height: 6, class: 'seg s-at_risk' }, svg);
    el('rect', { x: 8, y: 7, width: 3, height: 6, class: 'seg s-on_track' }, svg);
    el('rect', { x: 19, y: 1, width: 3, height: 12, class: 'seg s-proposed' }, svg);
  });

  const zoomBox = html('div', 'zoom', bar);
  const button = (text, label, fn) => {
    const b = html('button', '', zoomBox, text);
    b.type = 'button'; b.title = label; b.setAttribute('aria-label', label);
    b.addEventListener('click', fn);
  };
  const scale = () => (zoom === 'fit' ? fitScale() : zoom);
  button('−', 'Zoom out', () => { zoom = Math.max(0.25, scale() / 1.25); draw(current); });
  button('+', 'Zoom in', () => { zoom = Math.min(2.5, scale() * 1.25); draw(current); });
  button('Fit', 'Fit the map to the window', () => { zoom = 'fit'; draw(current); });
}

// Scale that fits the whole graph in the canvas (never enlarges beyond 1.2x).
const fitScale = () => {
  const canvas = root.querySelector('.canvas');
  const g = current.graph;
  if (!canvas || !g?.width) return 1;
  return Math.min(1.2, (canvas.clientWidth - 8) / g.width, (canvas.clientHeight - 8) / g.height);
};

// ---------- drawing ----------

// Coloured segments down one edge of a box, proportional to the status mix.
function segments(g, mix, x, y, h) {
  const total = mix.reduce((s, [, n]) => s + n, 0);
  if (!total) return;
  let top = y;
  for (const [st, n] of mix) {
    const sh = (h * n) / total;
    el('rect', { x, y: top, width: 5, height: sh, class: `seg s-${st}` }, g);
    top += sh;
  }
}

function draw(data = {}) {
  current = data;
  const { mode = 'teams', graph, selected } = data;
  root.textContent = '';
  toolbar(mode);
  const canvas = html('div', 'canvas', root);
  if (!graph || !graph.nodes.length) {
    html('p', 'empty', canvas, graph ? 'Nothing to show with the current filters.' : 'Loading the map…');
    return;
  }
  const scale = zoom === 'fit' ? fitScale() : zoom;
  const svg = el('svg', { viewBox: `0 0 ${graph.width} ${graph.height}`, width: Math.round(graph.width * scale),
    height: Math.round(graph.height * scale), role: 'img', 'aria-label': mode === 'tasks' ? 'Task dependency map' : 'Team dependency map' }, canvas);
  canvas.addEventListener('click', () => { if (selected?.kind && selected.kind !== 'none') select({ kind: 'none' }); });
  markers(svg);

  const sel = selected ?? {};
  const active = sel.kind && sel.kind !== 'none';
  const touches = (e) => sel.kind === 'node' && (e.from === sel.id || e.to === sel.id);

  const edgeLayer = el('g', {}, svg);
  for (const e of graph.edges) {
    const isSel = (sel.kind === 'pair' && sel.id === e.id) || touches(e);
    const g = el('g', { class: `edge${isSel ? ' selected' : ''}${active && !isSel ? ' dim' : ''}`, tabindex: 0, role: 'button',
      'aria-label': mode === 'tasks' ? `${e.fromName} blocks ${e.toName}` : `${e.fromName} owes ${e.toName}: ${e.total} promise(s)` }, edgeLayer);
    for (const st of e.strands) {
      const level = st.urgency?.level;
      const sg = el('g', { class: `strand s-${st.status}` }, g);
      el('path', { d: st.path, class: 'hit' }, sg);   // wide invisible stroke, easier to click
      el('path', { d: st.path, class: `line s-${st.status}${st.status === 'proposed' ? ' dashed' : ''}${isHot(level) ? ' hot' : ''}`,
        'marker-end': `url(#arrow-${st.status})` }, sg);
      const promises = st.promises ?? [];
      title(sg, promises.length
        ? `${mode === 'tasks' ? `${e.fromName} blocks ${e.toName}` : `${e.fromName} → ${e.toName}`}: ${promises.length} promise(s)\n`
          + promises.map((p) => `• ${p.deliverableIssueKey}: ${p.statement} (${LABEL[p.status] ?? p.status}, due ${p.committedDate}`
            + `${p.urgency && p.urgency.level !== 'none' ? `, ${p.urgency.level} ${p.urgency.score}` : ''})`).join('\n')
        : `${e.fromName} blocks ${e.toName}${st.status === 'late' ? `\n${e.toName} will finish after its due date` : ''}`);
    }
    // Count circle: how many promises this arrow carries; pink when any of them is at risk or breached.
    if (e.total > 1 || e.troubled) {
      const label = el('g', { class: 'label' }, g);
      el('circle', { cx: e.labelX, cy: e.labelY + 2, r: 9, class: `count${e.troubled ? ' troubled' : ''}` }, label);
      el('text', { x: e.labelX, y: e.labelY + 5.5, 'text-anchor': 'middle' }, label).textContent = String(e.total);
    }
    onActivate(g, () => select(sel.kind === 'pair' && sel.id === e.id
      ? { kind: 'none' } : { kind: 'pair', id: e.id, from: e.fromName, to: e.toName }));
  }

  const nodeLayer = el('g', {}, svg);
  for (const n of graph.nodes) {
    const isSel = sel.kind === 'node' && sel.id === n.id;
    const linked = (sel.kind === 'pair' && graph.edges.some((e) => e.id === sel.id && (e.from === n.id || e.to === n.id)))
      || (sel.kind === 'node' && graph.edges.some((e) => touches(e) && (e.from === n.id || e.to === n.id)));
    const g = el('g', { class: `node ${n.kind}${isSel ? ' selected' : ''}${active && !isSel && !linked ? ' dim' : ''}`,
      tabindex: 0, role: 'button', 'aria-label': n.kind === 'task' ? `Task ${n.name}` : `Team ${n.name}` }, nodeLayer);
    el('rect', { x: n.x, y: n.y, width: n.w, height: n.h, rx: 6, class: 'box' }, g);
    // left edge: promises it makes (team) or delivers (task); right edge: promises it waits on
    segments(g, n.leftMix?.length ? n.leftMix : [[n.status, 1]], n.x, n.y + 1, n.h - 2);
    segments(g, n.rightMix ?? [], n.x + n.w - 5, n.y + 1, n.h - 2);
    n.lines.forEach((ln, i) => {
      el('text', { x: n.x + 14, y: n.y + 19 + i * 16, class: ln.cls }, g).textContent = ln.text;
    });
    if (n.hot) {   // red (critical) or orange (high) badge: urgent promises owed by this team / on this task
      const b = el('g', { class: `badge u-${n.hotLevel}` }, g);
      el('circle', { cx: n.x + n.w - 3, cy: n.y + 3, r: 8 }, b);
      el('text', { x: n.x + n.w - 3, y: n.y + 7, 'text-anchor': 'middle' }, b).textContent = '!';
    }
    title(g, n.kind === 'task'
      ? `${n.name}: ${n.summary ?? ''}${n.team ? `\nTeam: ${n.team}` : ''}\n${n.dueDate ? `Due ${n.dueDate}` : 'No due date'}`
        + `${n.hot ? `\nDeliverable of ${n.hot} high or critical promise(s)` : ''}\nClick for its promises`
      : `${n.name}${n.hot ? `\n${n.hot} high or critical promise(s) owed` : ''}\nPromised to others: ${n.owes} (${n.owesTroubled} at risk or breached)`
        + `\nWaiting on others: ${n.owed} (${n.owedTroubled} at risk or breached)\nClick for its promises`);
    onActivate(g, () => select(isSel ? { kind: 'none' } : { kind: 'node', id: n.id, name: n.name }));
  }
}

window.addEventListener('resize', () => { if (zoom === 'fit') draw(current); });
draw();
view.theme?.enable?.().catch(() => {});   // follow Jira's light/dark theme where supported
events.on(EVT.data, (data) => {
  if (data?.mode !== current.mode) zoom = 'fit';   // a different map starts fitted again
  draw(data);
}).then(() => events.emit(EVT.ready, {}));
