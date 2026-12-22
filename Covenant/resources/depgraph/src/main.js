// Covenant dependency maps, rendered inside a UI Kit <Frame resource="depgraph" />.
// The page lays the graph out (src/engine/graphLayout.js) and sends it here over the Events API;
// this file only draws it as SVG and reports clicks back. It uses no inline styles or scripts,
// so the Frame needs no relaxed content security policy.
//
// View behaviour:
//  - Size: the map keeps a 16:9 shape of the page width (360 to 720 px tall). The frame measures its
//    own width and tells the page the height it wants (covenant:map-height); the page sets the
//    Frame to exactly that, so there is no empty space under the map.
//  - A new map opens at a readable zoom, scrolled to its most urgent box. After that, the zoom
//    and scroll position are kept: selecting or clearing a selection never moves the view.
//  - Arrows, by the same rule as the board's warnings (alertFrom in src/engine/teams.js):
//    critical (breached, or at risk with critical urgency) = bold red dotted line that flashes solid, large arrowhead;
//    at risk = solid orange, large arrowhead;
//    a Blocks link with no promise = magenta dashed, labelled "no promise" (a gap, not an urgency).
//  - Legend: a popup opened with the "Legend" button next to the zoom buttons. It floats over the
//    map (it does not scroll with it) and stays open across redraws until closed.
//  - Selecting a box or an arrow greys out everything not connected to it; clicking it again,
//    clicking empty space or pressing Escape clears the selection.
import { events, view } from '@forge/bridge';

const EVT = {
  ready: 'covenant:map-ready',     // frame -> page: send me the graph
  data: 'covenant:map-data',       // page -> frame: { mode, graph, selected }
  select: 'covenant:map-select',   // frame -> page: { mode, kind: 'node' | 'pair' | 'none', ... }
  height: 'covenant:map-height',   // frame -> page: { height } in px, the Frame height the map wants
};

const SVG = 'http://www.w3.org/2000/svg';
const LABEL = { critical: 'Critical', breached: 'Breached', at_risk: 'At risk', proposed: 'Awaiting confirmation',
  preview: 'Suggested (preview)', on_track: 'On track', delivered: 'Delivered',
  link: 'Blocks link, no promise', late: 'Blocks link, no promise; the blocked task finishes late',
  internal: 'Blocks link within one team', filtered: 'Blocks link; its promise is hidden by the filters',
  dismissed: 'Blocks link, marked as not a promise' };
const BIG_HEAD = new Set(['critical', 'breached', 'at_risk']);   // arrowheads that need to be seen
const GAP = new Set(['link', 'late']);                           // Blocks links no promise covers
const ARROW_STATUSES = Object.keys(LABEL);
const READABLE = 0.9;   // smallest zoom a new map opens at, so its text can be read
const root = document.getElementById('map');

let current = {};        // last data received
let scale = null;        // current zoom; null until the first draw of a map
let viewKey = null;      // which map the zoom and scroll belong to (mode + size)
let legendOpen = false;  // whether the legend popup is showing
let lastHeight = 0;      // last height reported to the page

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
// Escape closes the legend first; otherwise it clears the selection.
document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Escape') return;
  if (legendOpen) { legendOpen = false; draw(current); } else select({ kind: 'none' });
});

// Tells the page how tall the Frame should be: 16:9 of the available width, kept between 360 and 720 px.
function reportHeight() {
  const width = document.documentElement.clientWidth;
  if (!width) return;
  const height = Math.max(360, Math.min(720, Math.round((width * 9) / 16)));
  if (Math.abs(height - lastHeight) < 4) return;   // ignore tiny changes, so resizing cannot loop
  lastHeight = height;
  events.emit(EVT.height, { height });
}
window.addEventListener('resize', reportHeight);

const markers = (svg) => {
  const defs = el('defs', {}, svg);
  // Critical box-edge segments are striped red, like their dotted arrows, so they read apart from
  // the solid colours (at risk is solid orange, on edges as on arrows).
  const hatch = el('pattern', { id: 'hatch-critical', width: 4, height: 4, patternUnits: 'userSpaceOnUse',
    patternTransform: 'rotate(45)' }, defs);
  el('rect', { width: 4, height: 4, class: 'hatch-bg' }, hatch);
  el('rect', { width: 2, height: 4, class: 'hatch-fg' }, hatch);
  for (const s of ARROW_STATUSES) {
    // small arrowheads of a fixed size, whatever the line width
    const size = BIG_HEAD.has(s) ? 11 : 6;   // critical and at-risk arrowheads are larger
    const m = el('marker', { id: `arrow-${s}`, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: size, markerHeight: size,
      markerUnits: 'userSpaceOnUse', orient: 'auto-start-reverse' }, defs);
    el('path', { d: 'M0,1 L10,5 L0,9 z', class: `arrowhead s-${s}` }, m);
  }
};

// ---------- zoom ----------

const fitScale = (canvas, g) => Math.min(1.2, (canvas.clientWidth - 16) / g.width, (canvas.clientHeight - 16) / g.height);

// Resizes the drawing and keeps the point at the centre of the window where it was.
function setScale(next, canvas, svg) {
  const g = current.graph;
  const cx = (canvas.scrollLeft + canvas.clientWidth / 2) / scale;
  const cy = (canvas.scrollTop + canvas.clientHeight / 2) / scale;
  scale = Math.max(0.25, Math.min(2.5, next));
  svg.setAttribute('width', Math.round(g.width * scale));
  svg.setAttribute('height', Math.round(g.height * scale));
  canvas.scrollLeft = cx * scale - canvas.clientWidth / 2;
  canvas.scrollTop = cy * scale - canvas.clientHeight / 2;
}

function zoomBar(parent, canvas, svg) {
  const bar = html('div', 'zoom', parent);
  const button = (text, label, fn, cls = '') => {
    const b = html('button', cls, bar, text);
    b.type = 'button'; b.title = label; b.setAttribute('aria-label', label);
    b.addEventListener('click', (ev) => { ev.stopPropagation(); fn(); });
    return b;
  };
  const legendButton = button('Legend', legendOpen ? 'Hide the legend' : 'What do the colours mean?', () => {
    legendOpen = !legendOpen; draw(current);
  }, `legend-toggle${legendOpen ? ' on' : ''}`);
  legendButton.setAttribute('aria-expanded', String(legendOpen));
  if (!svg) return;   // nothing to zoom
  button('−', 'Zoom out', () => setScale(scale / 1.25, canvas, svg));
  button('+', 'Zoom in', () => setScale(scale * 1.25, canvas, svg));
  button('Fit', 'Show the whole map', () => setScale(fitScale(canvas, current.graph), canvas, svg));
  button('100%', 'Actual size', () => setScale(1, canvas, svg));
}

// ---------- legend popup ----------

// One legend row: a small SVG sample, the term in bold and a short explanation.
const sample = (parent, term, drawSample, detail) => {
  const item = html('div', 'item', parent);
  const svg = el('svg', { width: 34, height: 16, viewBox: '0 0 34 16', 'aria-hidden': 'true' }, item);
  markers(svg);
  drawSample(svg);
  const words = html('div', 'words', item);
  html('span', 'term', words, term);
  if (detail) html('span', 'detail', words, ` ${detail}`);
};
const lineSample = (status, extra = '') => (svg) => el('path', { d: 'M2,8 L28,8', class: `line s-${status}${extra}`,
  'marker-end': `url(#arrow-${status})` }, svg);
const edgeSample = (side, status) => (svg) => {
  el('rect', { x: 6, y: 1, width: 22, height: 14, rx: 2, class: 'mini-box' }, svg);
  el('rect', { x: side === 'left' ? 6 : 23, y: 1, width: 5, height: 14, class: `seg s-${status}` }, svg);
};
// The two warning symbols, the same as on the board and the issue panel (src/frontend/icons.jsx):
//   critical: red circle with a white exclamation mark
//   at risk:  orange triangle with a dark exclamation mark
function criticalMark(parent, cx, cy, r = 8) {
  const b = el('g', { class: 'badge critical' }, parent);
  el('circle', { cx, cy, r }, b);
  el('rect', { x: cx - 1.1, y: cy - r * 0.55, width: 2.2, height: r * 0.7, rx: 1, class: 'mark' }, b);
  el('circle', { cx, cy: cy + r * 0.45, r: 1.2, class: 'mark' }, b);
  return b;
}
function atRiskMark(parent, cx, cy, r = 9) {
  const b = el('g', { class: 'badge at-risk' }, parent);
  const h = r * 1.75;   // triangle height; its centre of gravity sits a little below cy
  el('path', { d: `M${cx},${cy - h * 0.6} L${cx + r},${cy + h * 0.4} L${cx - r},${cy + h * 0.4} Z`, 'stroke-linejoin': 'round' }, b);
  el('rect', { x: cx - 1.1, y: cy - h * 0.28, width: 2.2, height: h * 0.38, rx: 1, class: 'mark' }, b);
  el('circle', { cx, cy: cy + h * 0.23, r: 1.2, class: 'mark' }, b);
  return b;
}
const markSample = (kind) => (svg) => (kind === 'critical' ? criticalMark(svg, 17, 8, 7) : atRiskMark(svg, 17, 9, 8));
const countSample = (troubled) => (svg) => {
  el('circle', { cx: 17, cy: 8, r: 7, class: `count${troubled ? ' troubled' : ''}` }, svg);
  el('text', { x: 17, y: 11.5, 'text-anchor': 'middle', class: 'count-text' }, svg).textContent = '2';
};

function legendPanel(parent, mode) {
  const tasks = mode === 'tasks';
  const pop = html('div', 'legend-pop', parent);
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'Map legend');
  pop.addEventListener('click', (ev) => ev.stopPropagation());   // clicks inside do not clear the selection
  const head = html('div', 'pop-head', pop);
  html('span', 'pop-title', head, 'Legend');
  const close = html('button', 'pop-close', head, '×');
  close.type = 'button'; close.title = 'Close the legend'; close.setAttribute('aria-label', 'Close the legend');
  close.addEventListener('click', () => { legendOpen = false; draw(current); });

  const section = (heading) => { const s = html('div', 'section', pop); html('div', 'heading', s, heading); return s; };
  const status = section('Arrow colour: the promise\'s status');
  sample(status, 'Critical', lineSample('critical'), 'bold red dotted, flashing, large head: the date passed, or at risk with critical urgency');
  sample(status, 'At risk', lineSample('at_risk'), 'solid orange, large head: forecast is late, or work it needs is');
  sample(status, 'On track', lineSample('on_track'), 'forecast meets the committed date');
  sample(status, 'Awaiting confirmation', lineSample('proposed'), 'new; its owner has not confirmed it yet');
  sample(status, 'Delivered', lineSample('delivered'), 'cyan: done');

  const urgency = section('Warnings on boxes');
  sample(urgency, 'Red circle', markSample('critical'), tasks ? 'the task delivers a critical promise' : 'the team owes a critical promise');
  sample(urgency, 'Orange triangle', markSample('at_risk'), tasks ? 'a promise this task delivers is at risk' : 'a promise this team owes is at risk');
  sample(urgency, 'Bold arrow', lineSample('breached', ' hot'), 'carries a high or critical promise');
  sample(urgency, 'Number', countSample(false), 'the arrow carries that many promises of the same status');
  sample(urgency, 'Orange number', countSample(true), 'those promises are at risk or critical');

  const boxes = section(tasks ? 'Task boxes' : 'Team boxes');
  sample(boxes, 'Left edge', edgeSample('left', 'critical'), 'one slice per arrow coming in, in its colour (striped red = critical, solid orange = at risk)');
  sample(boxes, 'Right edge', edgeSample('right', 'on_track'), 'one slice per arrow going out, in its colour');
  html('div', 'note', boxes, 'Between two boxes there is one arrow per status, so a pair with an at-risk and an on-track promise has two arrows.');
  if (tasks) {
    sample(boxes, 'No promise', lineSample('link'), 'magenta dashed: A blocks B in Jira, but nobody promised a date. A gap to agree on, not an urgency');
    sample(boxes, 'No promise, late', lineSample('late'), 'thicker: the same gap, and B will finish after its due date');
    sample(boxes, 'Within one team', lineSample('internal'), 'thin grey: both tasks are the same team\'s, an internal step, not a promise between teams');
    sample(boxes, 'Promise filtered out', lineSample('filtered'), 'grey dots: a promise covers this link, but the filters hide it');
    sample(boxes, 'Not a promise', lineSample('dismissed'), 'grey dashed: someone decided this link needs no promise, so it is not a gap');
  }
  const loopSec = section('Circular dependencies');
  sample(loopSec, 'Shaded frame', (svg) => { el('rect', { x: 3, y: 1, width: 28, height: 14, rx: 4, class: 'frame mini-frame' }, svg); },
    `${tasks ? 'tasks' : 'teams'} whose promises go round in a circle: none can finish first`);
  sample(loopSec, '⟲ badge', (svg) => { const b = el('g', { class: 'badge loop' }, svg);
    el('rect', { x: 8, y: 0, width: 18, height: 16, rx: 4 }, b); el('text', { x: 17, y: 12, 'text-anchor': 'middle' }, b).textContent = '⟲'; },
  'the box is part of a loop');
  html('div', 'note', loopSec, 'Inside a frame, short arrows run down to the next member; the arrow that closes the loop runs up the side.');
  html('div', 'hint', pop, 'Click a box, an arrow or a loop frame to list its promises under the map. Click it again, click empty space or press Esc to clear.');
}

// ---------- drawing ----------

// Coloured slices down one edge of a box. The layout cuts each side into one slice per arrow
// attached there (in the order the arrows attach), so every slice has the colour of the arrow
// touching it.
function segments(g, segs, x) {
  for (const sg of segs ?? []) {
    el('rect', { x, y: sg.y0 + 1, width: 5, height: Math.max(1, sg.y1 - sg.y0 - 2), class: `seg s-${sg.status}` }, g);
  }
}

function draw(data = {}) {
  // Remember where the person was looking, so a redraw (e.g. a selection) does not move the view.
  const old = root.querySelector('.canvas');
  const kept = old ? { left: old.scrollLeft, top: old.scrollTop } : null;

  current = data;
  const { mode = 'teams', graph, selected } = data;
  root.textContent = '';
  const frame = html('div', 'viewport', root);
  const canvas = html('div', 'canvas', frame);
  if (!graph || !graph.nodes.length) {
    html('p', 'empty', canvas, graph ? 'Nothing to show with the current filters.' : 'Loading the map…');
    zoomBar(frame, canvas, null);
    if (legendOpen) legendPanel(frame, mode);
    return;
  }
  const svg = el('svg', { viewBox: `0 0 ${graph.width} ${graph.height}`, role: 'img',
    'aria-label': mode === 'tasks' ? 'Task dependency map' : 'Team dependency map' }, canvas);
  canvas.addEventListener('click', () => { if (selected?.kind && selected.kind !== 'none') select({ kind: 'none' }); });
  markers(svg);

  const sel = selected ?? {};
  const active = sel.kind && sel.kind !== 'none';
  const touches = (e) => sel.kind === 'node' && (e.from === sel.id || e.to === sel.id);
  // "Blocks without a promise": highlights every Jira link no promise covers
  const isGap = (e) => e.strands.every((st) => GAP.has(st.status));
  const inGaps = (e) => sel.kind === 'gaps' && isGap(e);
  const inSelLoop = (e) => sel.kind === 'loop' && e.loop === sel.id;

  // Loop frames, behind everything: a shaded box around teams (or tasks) whose promises go round in
  // a circle. Clicking the frame selects the whole loop.
  const groupLayer = el('g', {}, svg);
  for (const gr of graph.groups ?? []) {
    const isSel = sel.kind === 'loop' && sel.id === gr.id;
    const fg = el('g', { class: `loop-frame${isSel ? ' selected' : ''}${active && !isSel ? ' dim' : ''}`, tabindex: 0, role: 'button',
      'aria-label': `Circular dependency: ${gr.title}` }, groupLayer);
    el('rect', { x: gr.x, y: gr.y, width: gr.w, height: gr.h, rx: 10, class: 'frame' }, fg);
    const maxChars = Math.floor((gr.w - 20) / 6.2);
    const text = `⟲ Circular: ${gr.title}`;
    el('text', { x: gr.x + 10, y: gr.y + 17, class: 'frame-title' }, fg).textContent = text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
    title(fg, `Circular dependency: ${gr.title}\nEach of these waits, directly or indirectly, on all the others, so none can finish first.`
      + '\nRe-plan one of the promises inside the frame to break the loop. Click to list them.');
    onActivate(fg, () => select(isSel ? { kind: 'none' } : { kind: 'loop', id: gr.id, members: gr.members, title: gr.title }));
  }

  const edgeLayer = el('g', {}, svg);
  for (const e of graph.edges) {
    const isSel = (sel.kind === 'pair' && sel.id === e.id) || touches(e) || inSelLoop(e) || inGaps(e);
    const g = el('g', { class: `edge${isSel ? ' selected' : ''}${active && !isSel ? ' dim' : ''}`, tabindex: 0, role: 'button',
      'aria-label': mode === 'tasks' ? `${e.fromName} blocks ${e.toName}` : `${e.fromName} owes ${e.toName}: ${e.total} promise(s)` }, edgeLayer);
    for (const st of e.strands) {
      const level = st.urgency?.level;
      const sg = el('g', { class: `strand s-${st.status}` }, g);
      el('path', { d: st.path, class: 'hit' }, sg);   // wide invisible stroke, easier to click
      el('path', { d: st.path, class: `line s-${st.status}${isHot(level) ? ' hot' : ''}`,
        'marker-end': `url(#arrow-${st.status})` }, sg);
      const promises = st.promises ?? [];
      title(sg, promises.length
        ? `${mode === 'tasks' ? `${e.fromName} blocks ${e.toName}` : `${e.fromName} → ${e.toName}`}: ${promises.length} promise(s)\n`
          + promises.map((p) => `• ${p.deliverableIssueKey}: ${p.statement} (${LABEL[p.status] ?? p.status}, due ${p.committedDate}`
            + `${p.urgency && p.urgency.level !== 'none' ? `, ${p.urgency.level} ${p.urgency.score}` : ''})`).join('\n')
        // No promise on screen: the tooltip says which kind of link it is, so a grey arrow (no promise
        // needed, or one hidden by the filters) is never read as a gap; only magenta ones are gaps.
        : `${e.fromName} blocks ${e.toName}\n${LABEL[st.status] ?? ''}`
          + `${st.status === 'internal' ? ': a step inside one role, no promise needed' : ''}`
          + `${st.status === 'dismissed' ? ': someone decided it needs no promise, so it is not a gap' : ''}`
          + `${st.status === 'late' ? `\n${e.toName} will finish after its due date` : ''}`);
      // A Blocks link no promise covers says so on the arrow (task map).
      if (GAP.has(st.status) && st.labelX !== undefined) {
        const tag = el('g', { class: 'gap-tag' }, sg);
        el('rect', { x: st.labelX - 27, y: st.labelY - 7, width: 54, height: 14, rx: 7 }, tag);
        el('text', { x: st.labelX, y: st.labelY + 3.5, 'text-anchor': 'middle' }, tag).textContent = 'no promise';
      }
      // Number only when this arrow carries more than one promise of the same status; pink when
      // those promises are at risk or critical.
      if ((st.count ?? 0) > 1) {
        const label = el('g', { class: 'label' }, sg);
        const troubled = BIG_HEAD.has(st.status);
        el('circle', { cx: st.labelX, cy: st.labelY, r: 8, class: `count${troubled ? ' troubled' : ''}` }, label);
        el('text', { x: st.labelX, y: st.labelY + 3.5, 'text-anchor': 'middle' }, label).textContent = String(st.count);
      }
    }
    onActivate(g, () => select(sel.kind === 'pair' && sel.id === e.id
      ? { kind: 'none' } : { kind: 'pair', id: e.id, from: e.fromName, to: e.toName }));
  }

  const nodeLayer = el('g', {}, svg);
  for (const n of graph.nodes) {
    const isSel = sel.kind === 'node' && sel.id === n.id;
    const linked = (sel.kind === 'pair' && graph.edges.some((e) => e.id === sel.id && (e.from === n.id || e.to === n.id)))
      || (sel.kind === 'node' && graph.edges.some((e) => touches(e) && (e.from === n.id || e.to === n.id)))
      || (sel.kind === 'loop' && n.loop === sel.id)
      || (sel.kind === 'gaps' && graph.edges.some((e) => isGap(e) && (e.from === n.id || e.to === n.id)));
    const g = el('g', { class: `node ${n.kind}${isSel ? ' selected' : ''}${active && !isSel && !linked ? ' dim' : ''}`,
      tabindex: 0, role: 'button', 'aria-label': n.kind === 'task' ? `Task ${n.name}` : `Team ${n.name}` }, nodeLayer);
    el('rect', { x: n.x, y: n.y, width: n.w, height: n.h, rx: 6, class: 'box' }, g);
    // left edge: promises it waits on (arrows come in on the left);
    // right edge: promises it made or delivers (arrows leave on the right)
    segments(g, n.leftSegs, n.x);
    segments(g, n.rightSegs, n.x + n.w - 5);
    n.lines.forEach((ln, i) => {
      el('text', { x: n.x + 14, y: n.y + 19 + i * 16, class: ln.cls }, g).textContent = ln.text;
    });
    // Warnings on the top-right corner: red circle = owes (or delivers) a critical promise;
    // orange triangle = one of those promises is at risk. Both can show, the circle outermost.
    const critical = (n.critical ?? 0) > 0;
    if (critical) criticalMark(g, n.x + n.w - 3, n.y + 3);
    if (n.atRisk) atRiskMark(g, n.x + n.w - (critical ? 24 : 3), n.y + 3);
    if (n.loop) {  // ⟲ badge, top-left: this box is part of a circular dependency
      const b = el('g', { class: 'badge loop' }, g);
      el('rect', { x: n.x + 12, y: n.y - 8, width: 18, height: 16, rx: 4 }, b);   // on the top border, clear of the edge colours
      el('text', { x: n.x + 21, y: n.y + 4, 'text-anchor': 'middle' }, b).textContent = '⟲';
    }
    title(g, n.kind === 'task'
      ? `${n.name}: ${n.summary ?? ''}${n.team ? `\nTeam: ${n.team}` : ''}\n${n.dueDate ? `Due ${n.dueDate}` : 'No due date'}`
        + `${n.loop ? '\n⟲ Part of a circular dependency' : ''}`
        + `${n.critical ? `\n${n.critical} critical promise(s)` : ''}${n.atRisk ? `\n${n.atRisk} promise(s) at risk` : ''}\nClick for its promises`
      : `${n.name}${n.loop ? '\n⟲ Part of a circular dependency' : ''}${n.critical ? `\nOwes ${n.critical} critical promise(s)` : ''}${n.atRisk ? `\nOwes ${n.atRisk} promise(s) at risk` : ''}\nPromised to others: ${n.owes} (${n.owesTroubled} at risk or breached)`
        + `\nWaiting on others: ${n.owed} (${n.owedTroubled} at risk or breached)\nClick for its promises`);
    onActivate(g, () => select(isSel ? { kind: 'none' } : { kind: 'node', id: n.id, name: n.name }));
  }

  zoomBar(frame, canvas, svg);
  if (legendOpen) legendPanel(frame, mode);

  // Zoom and scroll: keep them for the same map; open a new map readable, at its most urgent box.
  const key = `${mode}:${graph.width}x${graph.height}`;
  if (key === viewKey && scale) {
    svg.setAttribute('width', Math.round(graph.width * scale));
    svg.setAttribute('height', Math.round(graph.height * scale));
    if (kept) { canvas.scrollLeft = kept.left; canvas.scrollTop = kept.top; }
    return;
  }
  viewKey = key;
  scale = Math.max(Math.min(READABLE, 1.2), fitScale(canvas, graph));
  svg.setAttribute('width', Math.round(graph.width * scale));
  svg.setAttribute('height', Math.round(graph.height * scale));
  const focus = [...graph.nodes].sort((a, b) => (b.critical ?? 0) - (a.critical ?? 0) || (b.atRisk ?? 0) - (a.atRisk ?? 0) || a.x - b.x)[0];
  canvas.scrollLeft = Math.max(0, (focus.x + focus.w / 2) * scale - canvas.clientWidth * 0.35);
  canvas.scrollTop = Math.max(0, (focus.y + focus.h / 2) * scale - canvas.clientHeight / 2);
}

draw();
reportHeight();
view.theme?.enable?.().catch(() => {});   // follow Jira's light/dark theme where supported
// Once listening: ask for the graph and (again) report the wanted height, in case the first report
// went out before the page was listening.
events.on(EVT.data, draw).then(() => { events.emit(EVT.ready, {}); lastHeight = 0; reportHeight(); });
