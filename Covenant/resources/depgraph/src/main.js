// Covenant dependency map, rendered inside a UI Kit <Frame resource="depgraph" />.
// The page lays the graph out (src/engine/graphLayout.js) and sends it here over the Events API;
// this file only draws it as SVG and reports clicks back. No inline styles or scripts, so the
// Frame needs no relaxed content security policy.
import { events, view } from '@forge/bridge';

export const EVT = {
  ready: 'covenant:map-ready',     // frame -> page: send me the graph
  data: 'covenant:map-data',       // page -> frame: { graph, selected }
  select: 'covenant:map-select',   // frame -> page: { kind: 'team' | 'pair' | 'none', ... }
};

const SVG = 'http://www.w3.org/2000/svg';
const LABEL = { breached: 'Breached', at_risk: 'At risk', unknown: 'Unknown', proposed: 'Awaiting confirmation',
  on_track: 'On track', delivered: 'Delivered' };
const root = document.getElementById('map');

const el = (name, attrs = {}, parent) => {
  const node = document.createElementNS(SVG, name);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) node.setAttribute(k, String(v));
  if (parent) parent.appendChild(node);
  return node;
};
const title = (node, text) => { el('title', {}, node).textContent = text; };
const shorten = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function draw({ graph, selected } = {}) {
  root.textContent = '';
  if (!graph || !graph.nodes.length) {
    const p = document.createElement('p');
    p.className = 'empty';
    p.textContent = 'No commitments match the current filters.';
    root.appendChild(p);
    return;
  }
  const svg = el('svg', { viewBox: `0 0 ${graph.width} ${graph.height}`, width: graph.width, height: graph.height,
    role: 'img', 'aria-label': 'Dependency map: teams and the commitments between them' }, root);

  const defs = el('defs', {}, svg);
  for (const s of Object.keys(LABEL)) {
    const m = el('marker', { id: `arrow-${s}`, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7,
      markerHeight: 7, orient: 'auto-start-reverse' }, defs);
    el('path', { d: 'M0,0 L10,5 L0,10 z', class: `arrowhead s-${s}` }, m);
  }

  const sel = selected ?? {};
  const touches = (e) => sel.kind === 'team' && (e.from === sel.team || e.to === sel.team);
  const edgeLayer = el('g', {}, svg);
  for (const e of graph.edges) {
    const isSel = (sel.kind === 'pair' && sel.id === e.id) || touches(e);
    const dim = sel.kind && sel.kind !== 'none' && !isSel;
    const g = el('g', { class: `edge s-${e.status}${isSel ? ' selected' : ''}${dim ? ' dim' : ''}`, tabindex: 0,
      role: 'button', 'aria-label': `${e.fromName} owes ${e.toName}: ${e.total} commitment(s)` }, edgeLayer);
    // One strand per commitment: parallel arrows, each coloured by its own status. A strand is
    // thicker and glows when that promise has high or critical urgency.
    const hotLevel = (level) => level === 'critical' || level === 'high';
    for (const st of e.strands ?? [{ path: e.path, status: e.status }]) {
      const level = st.urgency?.level;
      const sg = el('g', { class: `strand s-${st.status}${hotLevel(level) ? ` hot u-${level}` : ''}` }, g);
      el('path', { d: st.path, class: 'hit' }, sg);   // wide invisible stroke, easier to click
      el('path', { d: st.path, class: `line${st.status === 'proposed' ? ' dashed' : ''}`,
        'marker-end': `url(#arrow-${st.status})` }, sg);
      if (st.statement) {
        title(sg, `${st.deliverableIssueKey}: ${st.statement}\n${LABEL[st.status] ?? st.status}, due ${st.committedDate}`
          + `${level && level !== 'none' ? `\nUrgency: ${level} ${st.urgency.score}` : ''}`
          + '\nClick to list this pair\'s commitments');
      }
    }
    const label = el('g', { class: `label${hotLevel(e.hotLevel) ? ` hot u-${e.hotLevel}` : ''}` }, g);
    const text = `${e.total}${e.troubled ? ` · ${e.troubled} at risk` : ''}`
      + `${hotLevel(e.hotLevel) ? ` · ${e.hotLevel}` : ''}${e.extra ? ` · +${e.extra} more` : ''}`;
    const w = 12 + text.length * 6.2;
    el('rect', { x: e.labelX - w / 2, y: e.labelY - 11, width: w, height: 18, rx: 9 }, label);
    el('text', { x: e.labelX, y: e.labelY + 2, 'text-anchor': 'middle' }, label).textContent = text;
    const counts = Object.entries(LABEL).filter(([s]) => e.counts[s]).map(([s, l]) => `${l}: ${e.counts[s]}`).join(', ');
    title(g, `${e.fromName} → ${e.toName}\n${counts}${e.nextDue ? `\nNext due: ${e.nextDue}` : ''}`
      + `${e.mostUrgent && e.mostUrgent.level !== 'none' ? `\nMost urgent: ${e.mostUrgent.level} ${e.mostUrgent.score}` : ''}`
      + '\nClick to list these commitments');
    const pick = () => events.emit(EVT.select, isSel && sel.kind === 'pair'
      ? { kind: 'none' } : { kind: 'pair', id: e.id, from: e.fromName, to: e.toName });
    g.addEventListener('click', pick);
    g.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pick(); } });
  }

  const nodeLayer = el('g', {}, svg);
  for (const n of graph.nodes) {
    const isSel = sel.kind === 'team' && sel.team === n.id;
    const linked = sel.kind === 'pair' && (sel.from === n.name || sel.to === n.name);
    const dim = sel.kind && sel.kind !== 'none' && !isSel && !linked
      && !(sel.kind === 'team' && graph.edges.some((e) => touches(e) && (e.from === n.id || e.to === n.id)));
    const g = el('g', { class: `node s-${n.status}${isSel ? ' selected' : ''}${dim ? ' dim' : ''}`, tabindex: 0,
      role: 'button', 'aria-label': `Team ${n.name}` }, nodeLayer);
    el('rect', { x: n.x, y: n.y, width: n.w, height: n.h, rx: 8, class: 'box' }, g);
    el('rect', { x: n.x, y: n.y, width: 6, height: n.h, rx: 3, class: 'stripe' }, g);
    el('text', { x: n.x + 16, y: n.y + 22, class: 'name' }, g).textContent = shorten(n.name, 20);
    const sub = `owes ${n.owes}${n.owesTroubled ? ` (${n.owesTroubled} at risk)` : ''} · waits on ${n.owed}`;
    el('text', { x: n.x + 16, y: n.y + 42, class: 'sub' }, g).textContent = shorten(sub, 30);
    if (n.hot) {   // red (critical) or orange (high) badge: this team owes urgent promises
      const b = el('g', { class: `badge u-${n.hotLevel}` }, g);
      el('circle', { cx: n.x + n.w - 4, cy: n.y + 4, r: 11 }, b);
      el('text', { x: n.x + n.w - 4, y: n.y + 8, 'text-anchor': 'middle' }, b).textContent = n.hot > 1 ? `!${n.hot}` : '!';
    }
    title(g, `${n.name}${n.hot ? `\n${n.hot} high or critical promise(s) owed` : ''}\nPromised to others: ${n.owes} (${n.owesTroubled} at risk or breached)\n`
      + `Waiting on others: ${n.owed} (${n.owedTroubled} at risk or breached)\nClick to filter to this team`);
    const pick = () => events.emit(EVT.select, isSel ? { kind: 'none' } : { kind: 'team', team: n.id, name: n.name });
    g.addEventListener('click', pick);
    g.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pick(); } });
  }
}

draw();
view.theme?.enable?.().catch(() => {});   // follow Jira's light/dark theme where supported
events.on(EVT.data, draw).then(() => events.emit(EVT.ready, {}));
