import { describe, it, expect, vi } from 'vitest';

// The adapter's pure helpers are tested here; the Forge runtime itself is not available in tests.
vi.mock('@forge/api', () => ({ default: {}, route: () => '' }));
const { nodesFrom, summarize, cloudIdFrom, workItemAri } = await import('../teamworkGraph.js');

const node = (typename, extra = {}) => ({ __typename: 'CypherQueryResultNode', id: `n-${Math.random()}`,
  data: { __typename: typename, ...extra } });
const response = (values, hasNextPage = false) => ({ data: { customQuery: {
  edges: values.map((value) => ({ node: { columns: [{ key: 'x', value }] } })),
  pageInfo: { hasNextPage } } } });

describe('teamwork graph adapter', () => {
  it('builds a Jira work item ARI', () => {
    expect(workItemAri('abc-123', '10001')).toBe('ari:cloud:jira:abc-123:issue/10001');
  });

  it('finds the cloud id in resolver context, Rovo payload context or installContext', () => {
    expect(cloudIdFrom({ cloudId: 'c1' })).toBe('c1');
    expect(cloudIdFrom(undefined, { installContext: 'ari:cloud:jira::site/7607d59e-650b' })).toBe('7607d59e-650b');
    expect(cloudIdFrom(undefined, {})).toBeNull();
  });

  it('flattens single nodes and list nodes', () => {
    const list = { __typename: 'CypherQueryResultListNode', nodes: [node('AtlassianTeam'), node('AtlassianTeam')] };
    expect(nodesFrom(response([node('AtlassianTeam'), list]))).toHaveLength(3);
    expect(nodesFrom({ data: null })).toEqual([]);
  });

  it('summarises teams (deduplicated) and code activity by type', () => {
    const team = node('AtlassianTeam', { id: 't1', displayName: 'Payments' });
    const s = summarize([team, team], [node('ExternalBranch'), node('ExternalCommit'), node('ExternalCommit'),
      node('ExternalBuild'), node('SomethingElse')], true);
    expect(s.owningTeams).toEqual([{ id: 't1', name: 'Payments' }]);
    expect(s.activity).toEqual({ branches: 1, commits: 2, builds: 1, total: 4, truncated: true });
  });

  it('reports no activity query as null, and an empty one as zero', () => {
    expect(summarize([], null).activity).toBeNull();
    expect(summarize([], []).activity.total).toBe(0);
  });
});
