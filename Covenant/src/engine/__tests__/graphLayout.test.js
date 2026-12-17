import { describe, it, expect } from 'vitest';
import { graphModel, layoutGraph, worstStatus } from '../graphLayout.js';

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

  it('draws one strand per commitment between the same teams, worst first, and flags hot teams', () => {
    const g = layoutGraph(graphModel([
      c('a', 'Payments', 'Mobile'),
      c('b', 'Payments', 'Mobile', { risk: 'at_risk', urgency: { score: 80, level: 'critical' } }),
    ]));
    const e = g.edges[0];
    expect(e.strands.map((s) => s.status)).toEqual(['at_risk', 'on_track']);
    expect(new Set(e.strands.map((s) => s.path)).size).toBe(2);
    expect(e.hotLevel).toBe('critical');
    expect(g.nodes.find((n) => n.name === 'Payments')).toMatchObject({ hot: 1, hotLevel: 'critical' });
  });
});
