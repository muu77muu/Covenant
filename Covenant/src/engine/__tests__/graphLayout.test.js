import { describe, it, expect } from 'vitest';
import { graphModel, layoutGraph, worstStatus, taskModel, teamOfTask } from '../graphLayout.js';

const c = (id, from, to, over = {}) => ({ id, confirmation: 'confirmed', lifecycle: 'open', risk: 'on_track',
  providerTeam: from, recipientTeam: to, deliverableIssueKey: `${id}-1`, committedDate: '2026-12-20', ...over });

describe('graph model', () => {
  const model = graphModel([
    c('a', 'Platform', 'Payments', { risk: 'at_risk' }),
    c('b', 'Payments', 'Mobile'),
    c('d', 'Mobile', 'Marketing', { confirmation: 'proposed' }),
  ]);

  it('has one node per team and one edge per team pair, coloured by the worst commitment', () => {
    expect(model.nodes.map((n) => n.name).sort()).toEqual(['Marketing', 'Mobile', 'Payments', 'Platform']);
    expect(model.edges.map((e) => `${e.fromName}->${e.toName}:${e.status}`))
      .toEqual(['Platform->Payments:at_risk', 'Payments->Mobile:on_track', 'Mobile->Marketing:proposed']);
  });

  it('picks the worst status', () => {
    expect(worstStatus({ on_track: 2, breached: 1 })).toBe('breached');
    expect(worstStatus({})).toBe('on_track');
  });

  it('lays providers out left of the teams waiting on them', () => {
    const g = layoutGraph(model);
    const x = Object.fromEntries(g.nodes.map((n) => [n.name, n.x]));
    expect(x.Platform).toBeLessThan(x.Payments);
    expect(x.Payments).toBeLessThan(x.Mobile);
    expect(x.Mobile).toBeLessThan(x.Marketing);
    expect(g.edges.every((e) => e.path.startsWith('M') && !e.back)).toBe(true);
    expect(g.width).toBeGreaterThan(0);
  });

  it('gathers a loop into one framed group with no backward arrows', () => {
    const g = layoutGraph(graphModel([c('a', 'A', 'B'), c('b', 'B', 'A')]));
    expect(g.nodes).toHaveLength(2);
    expect(g.edges.filter((e) => e.back)).toHaveLength(0);
    expect(g.groups).toHaveLength(1);
    expect(g.groups[0].names).toHaveLength(2);
    expect(g.nodes.every((n) => n.loop === g.groups[0].id)).toBe(true);
    expect(g.edges.every((e) => e.loop === g.groups[0].id)).toBe(true);
  });

  it('stacks loop members in one column, inside the frame, joined by short arrows', () => {
    // A -> B -> C -> D -> B: B, C and D form a loop; E feeds D.
    const g = layoutGraph(graphModel([c('1', 'A', 'B'), c('2', 'B', 'C'), c('3', 'C', 'D'), c('4', 'D', 'B'), c('5', 'E', 'D')]));
    const n = Object.fromEntries(g.nodes.map((x) => [x.name, x]));
    const [frame] = g.groups;
    expect(frame.names).toEqual(['B', 'C', 'D']);            // loop order, starting where work comes in
    expect(new Set([n.B.layer, n.C.layer, n.D.layer]).size).toBe(1);
    expect(n.A.layer).toBe(n.B.layer - 1);
    expect(n.E.layer).toBe(n.D.layer - 1);
    for (const m of [n.B, n.C, n.D]) {
      expect(m.x).toBeGreaterThan(frame.x); expect(m.x + m.w).toBeLessThan(frame.x + frame.w);
      expect(m.y).toBeGreaterThan(frame.y); expect(m.y + m.h).toBeLessThan(frame.y + frame.h);
    }
    expect(n.B.y).toBeLessThan(n.C.y); expect(n.C.y).toBeLessThan(n.D.y);
    const ret = g.edges.find((e) => e.fromName === 'D' && e.toName === 'B');   // closes the loop
    expect(ret.back).toBe(false);
    for (const [px, py] of ret.strands[0].points) {                           // stays inside the frame
      expect(px).toBeGreaterThanOrEqual(frame.x); expect(px).toBeLessThanOrEqual(frame.x + frame.w);
      expect(py).toBeGreaterThanOrEqual(frame.y); expect(py).toBeLessThanOrEqual(frame.y + frame.h);
    }
  });

  it('handles an empty graph', () => {
    expect(layoutGraph({ nodes: [], edges: [] })).toEqual({ nodes: [], edges: [], groups: [], width: 0, height: 0 });
  });

  it('draws one arrow per warning class between two teams, never merging colours, and flags hot teams', () => {
    const m = graphModel([
      c('a', 'Payments', 'Mobile'),
      c('b', 'Payments', 'Mobile', { risk: 'at_risk', urgency: { score: 80, level: 'critical' } }),
      c('d', 'Payments', 'Mobile', { risk: 'at_risk' }),
    ]);
    const g = layoutGraph(m);
    const e = g.edges[0];
    // at risk + critical urgency is "critical" (red); at risk below critical stays "at risk" (yellow)
    expect(e.strands.map((st) => [st.status, st.count])).toEqual([['critical', 1], ['at_risk', 1], ['on_track', 1]]);
    expect(e.strands[0].urgency.level).toBe('critical');
    expect(e).toMatchObject({ total: 3, troubled: 2, hotLevel: 'critical' });
    const pay = g.nodes.find((n) => n.name === 'Payments');
    expect(pay).toMatchObject({ hot: 1, hotLevel: 'critical', critical: 1, atRisk: 1 });
  });

  it('never marks a healthy promise critical, whatever its urgency score', () => {
    const g = graphModel([c('a', 'Payments', 'Mobile', { urgency: { score: 90, level: 'critical' } })]);
    expect(g.edges[0].strands[0].status).toBe('on_track');
    expect(g.nodes.find((n) => n.name === 'Payments')).toMatchObject({ critical: 0, atRisk: 0 });
  });

  it('colours box edges slice by slice to match the arrows attached there', () => {
    const g = layoutGraph(graphModel([
      c('a', 'Payments', 'Mobile'), c('b', 'Payments', 'Mobile', { risk: 'at_risk' }), c('x', 'Payments', 'Web', { lifecycle: 'breached' }),
    ]));
    const pay = g.nodes.find((n) => n.name === 'Payments');
    const strands = g.edges.flatMap((e) => e.strands);
    expect(pay.rightSegs).toHaveLength(3);
    for (const st of strands) {
      const [x, y] = st.points[0];   // where the arrow leaves Payments
      expect(x).toBe(pay.x + pay.w);
      const seg = pay.rightSegs.find((sg) => y > sg.y0 && y < sg.y1);
      expect(seg.status).toBe(st.status);
    }
    const mobile = g.nodes.find((n) => n.name === 'Mobile');
    expect(mobile.leftSegs.map((sg) => sg.status).sort()).toEqual(['at_risk', 'on_track']);
  });

  // Samples every strand and checks no point falls inside a box other than its own two ends.
  const crossesBoxes = (g) => g.edges.some((e) => e.strands.some((st) => {
    for (let i = 1; i < st.points.length; i += 1) {
      const [x0, y0] = st.points[i - 1]; const [x1, y1] = st.points[i];
      for (let t = 0; t <= 1; t += 0.05) {
        const x = x0 + (x1 - x0) * t; const y = y0 + (y1 - y0) * t;
        if (g.nodes.some((n) => n.id !== e.from && n.id !== e.to && x > n.x + 1 && x < n.x + n.w - 1 && y > n.y + 1 && y < n.y + n.h - 1)) return true;
      }
    }
    return false;
  }));

  it('routes arrows that skip a column around the boxes, not underneath them', () => {
    const g = layoutGraph(graphModel([c('a', 'A', 'B'), c('b', 'B', 'C'), c('d', 'A', 'C'), c('e', 'A', 'D'), c('f', 'D', 'C')]));
    expect(crossesBoxes(g)).toBe(false);
  });

  it('gives every arrow its own entry and exit point on a box', () => {
    const g = layoutGraph(graphModel([c('a', 'A', 'B'), c('b', 'C', 'B'), c('d', 'A', 'C'), c('e', 'D', 'B'), c('f', 'A', 'D')]));
    const starts = g.edges.flatMap((e) => e.strands.map((s) => s.points[0].join()));
    const ends = g.edges.flatMap((e) => e.strands.map((s) => s.points[s.points.length - 1].join()));
    expect(new Set(starts).size).toBe(starts.length);
    expect(new Set(ends).size).toBe(ends.length);
  });
});

describe('task map', () => {
  const commitments = [
    c('p', 'Platform', 'Payments', { deliverableIssueKey: 'AUTH-1', dependentIssueKeys: ['PAY-1'], risk: 'at_risk',
      urgency: { score: 80, level: 'critical' }, impact: [{ issueKey: 'PAY-1', days: 2 }] }),
  ];
  const tasks = {
    'AUTH-1': { summary: 'Auth', dueDate: '2026-12-12', blocks: ['PAY-1'], labels: [] },
    'PAY-1': { summary: 'Payment API', dueDate: '2026-12-15', blocks: ['MOB-1'], labels: ['team-payments'] },
    'MOB-1': { summary: 'Mobile UI', dueDate: '2026-12-18', blocks: [], labels: [] },
  };
  const m = taskModel(commitments, tasks, '2026-12-10');

  it('draws Blocks links, colouring the one that carries a promise', () => {
    const link = m.edges.find((e) => e.id === 'AUTH-1->PAY-1');
    expect(link.strands[0]).toMatchObject({ status: 'critical' });   // at risk with critical urgency
    expect(link.strands[0].promises[0].teams).toBe('Platform → Payments');
    expect(link.hotLevel).toBe('critical');
    expect(m.edges.find((e) => e.id === 'PAY-1->MOB-1').strands[0].status).toBe('link');
  });

  it('marks late tasks and resolves teams from the Team field, labels or commitments', () => {
    const pay = m.nodes.find((n) => n.id === 'PAY-1');
    expect(pay.status).toBe('at_risk');
    expect(pay.lines[2]).toMatchObject({ cls: 'due late' });
    expect(pay.team).toBe('Payments');
    expect(m.nodes.find((n) => n.id === 'AUTH-1').team).toBe('Platform');
    expect(teamOfTask('X-1', { team: 'Web' }, [], [])).toBe('Web');
    expect(layoutGraph(m).nodes).toHaveLength(3);
  });
});

describe('task map links without a promise on screen', () => {
  const tasks = {
    'A-1': { summary: 'a', blocks: ['A-2', 'A-3'], team: 'Backend' },
    'A-2': { summary: 'b', blocks: [], team: 'Backend' },
    'A-3': { summary: 'c', blocks: ['A-4'], team: 'QA' },
    'A-4': { summary: 'd', blocks: [], team: 'Support' },
  };
  const promise = { id: 'p1', deliverableIssueKey: 'A-3', dependentIssueKeys: ['A-4'], providerTeam: 'QA', recipientTeam: 'Support',
    confirmation: 'confirmed', lifecycle: 'open', risk: 'on_track' };
  it('tells a gap from an internal step and from a promise the filters hide', () => {
    const m = taskModel([], tasks, '2026-12-10', { context: [promise] });
    const status = Object.fromEntries(m.edges.map((e) => [e.id, e.status]));
    expect(status).toEqual({ 'A-1->A-2': 'internal', 'A-1->A-3': 'link', 'A-3->A-4': 'filtered' });
  });
  it('draws a link marked "Not a promise" as decided, not as a gap; a promise on it still wins', () => {
    const m = taskModel([], tasks, '2026-12-10', { context: [promise], dismissed: ['A-1>A-3', 'A-3>A-4'] });
    const status = Object.fromEntries(m.edges.map((e) => [e.id, e.status]));
    expect(status).toEqual({ 'A-1->A-2': 'internal', 'A-1->A-3': 'dismissed', 'A-3->A-4': 'filtered' });
  });
});
