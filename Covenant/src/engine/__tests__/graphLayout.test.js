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
    expect(worstStatus({})).toBe('unknown');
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

  it('terminates on cycles and draws the back arrow as a loop', () => {
    const g = layoutGraph(graphModel([c('a', 'A', 'B'), c('b', 'B', 'A')]));
    expect(g.nodes).toHaveLength(2);
    expect(g.edges.filter((e) => e.back)).toHaveLength(1);
  });

  it('handles an empty graph', () => {
    expect(layoutGraph({ nodes: [], edges: [] })).toEqual({ nodes: [], edges: [], width: 0, height: 0 });
  });

  it('draws one arrow per team pair, coloured by its worst promise, and flags hot teams', () => {
    const m = graphModel([
      c('a', 'Payments', 'Mobile'),
      c('b', 'Payments', 'Mobile', { risk: 'at_risk', urgency: { score: 80, level: 'critical' } }),
    ]);
    const g = layoutGraph(m);
    const e = g.edges[0];
    expect(e.strands).toHaveLength(1);
    expect(e.strands[0]).toMatchObject({ status: 'at_risk', urgency: { level: 'critical' } });
    expect(e.strands[0].promises.map((p) => p.status)).toEqual(['at_risk', 'on_track']);
    expect(e).toMatchObject({ total: 2, troubled: 1, hotLevel: 'critical' });
    const pay = g.nodes.find((n) => n.name === 'Payments');
    expect(pay).toMatchObject({ hot: 1, hotLevel: 'critical' });
    expect(pay.leftMix).toEqual([['at_risk', 1], ['on_track', 1]]);
    expect(g.nodes.find((n) => n.name === 'Mobile').rightMix).toEqual([['at_risk', 1], ['on_track', 1]]);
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
    expect(link.strands[0]).toMatchObject({ status: 'at_risk' });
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
