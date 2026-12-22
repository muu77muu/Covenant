import { describe, it, expect, vi, beforeEach } from 'vitest';

// Runs "Load demo data" end to end against a fake Jira and an in-memory store, the way the page
// does it: one call per step until { done } or { error }.

const jiraState = { issues: [], links: [], comments: 0, n: 0, failCommentsOnce: false };
const json = (body, status = 200) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
async function requestJira(path, { method = 'GET', body } = {}) {
  const b = body ? JSON.parse(body) : null;
  if (method === 'POST' && path === '/rest/api/3/issue') {
    jiraState.n += 1;
    const issue = { key: `ORB-${jiraState.n}`, summary: b.fields.summary, labels: b.fields.labels };
    jiraState.issues.push(issue);
    return json({ key: issue.key, id: String(jiraState.n) }, 201);
  }
  if (path.startsWith('/rest/api/3/search/jql')) {
    return json({ issues: jiraState.issues.map((i) => ({ key: i.key, fields: { summary: i.summary } })) });
  }
  if (path === '/rest/api/3/issueLink') { jiraState.links.push(b); return json(null, 201); }
  if (path.endsWith('/comment')) {
    if (jiraState.failCommentsOnce) { jiraState.failCommentsOnce = false; return json({ error: 'nope' }, 500); }
    jiraState.comments += 1; return json({ id: String(1000 + jiraState.comments) }, 201);
  }
  if (path.startsWith('/rest/api/3/user/assignable/search')) return json([]);
  if (path.endsWith('/assignee')) return { ok: true, status: 204, json: async () => null, text: async () => '' };
  if (path.endsWith('/transitions') && method === 'GET') return json({ transitions: [{ id: '31', to: { statusCategory: { key: 'done' } } }] });
  if (path.endsWith('/transitions')) return { ok: true, status: 204, json: async () => null, text: async () => '' };
  return json({}, 404);
}
vi.mock('@forge/api', () => ({
  default: { asApp: () => ({ requestJira }) },
  route: (strings, ...vals) => strings.reduce((out, s, i) => out + s + (i < vals.length ? String(vals[i]) : ''), ''),
}));

const store = { commitments: new Map(), decisions: new Map(), outcomes: [] };
vi.mock('../../adapters/store.js', () => ({
  getCommitment: async (id) => store.commitments.get(id),
  putCommitment: async (c) => { store.commitments.set(c.id, c); },
  deleteCommitment: async (c) => { store.commitments.delete(c.id); },
  commitmentsForProject: async () => [...store.commitments.values()],
  putDecision: async (d) => { store.decisions.set(d.id, d); },
  activeDecisions: async () => [...store.decisions.values()],
  deleteDecision: async (id) => { store.decisions.delete(id); },
  recordOutcome: async (_p, list) => { const ids = new Set(list.map((o) => o.id)); store.outcomes = [...store.outcomes.filter((o) => !ids.has(o.id)), ...list]; },
  removeOutcomes: async (_p, keep) => { store.outcomes = store.outcomes.filter(keep); },
}));
vi.mock('../../triggers/evaluate.js', () => ({ reevaluate: async () => {} }));

const { seed, SCENARIO } = await import('../seed.js');

// The page's loop (Board.jsx runSteps): at most 30 calls.
async function load({ stopAfter } = {}) {
  let payload = {};
  for (let i = 0; i < 30; i += 1) {
    const r = await seed('ORB', 'acc-me', payload, '2026-12-22');
    if (r.error || r.done) return { ...r, calls: i + 1 };
    if (stopAfter === r.step) return { stopped: r.step };
    payload = { step: r.next, offset: r.offset ?? 0, carry: r.carry };
  }
  return { error: 'too many steps' };
}

beforeEach(() => {
  Object.assign(jiraState, { issues: [], links: [], comments: 0, n: 0, failCommentsOnce: false });
  store.commitments.clear(); store.decisions.clear(); store.outcomes = [];
});

describe('loading the demo', () => {
  it('records every promise, links every task and finishes well inside the page\'s step limit', async () => {
    const r = await load();
    expect(r.error).toBeUndefined();
    expect(r.done).toBe(true);
    expect(r.calls).toBeLessThan(20);
    expect(jiraState.issues).toHaveLength(20);
    expect(jiraState.links).toHaveLength(SCENARIO.TASKS.flatMap((t) => t.blocks).length);
    expect(store.commitments.size).toBe(SCENARIO.COMMITMENTS.length);
    expect(store.decisions.size).toBe(2);
    // every promise is between roles, never people
    const roles = new Set(SCENARIO.TASKS.map((t) => t.team));
    for (const c of store.commitments.values()) {
      expect(roles.has(c.providerTeam)).toBe(true);
      expect(roles.has(c.recipientTeam) || /\((customer|v3\.0 launch)\)/.test(c.recipientTeam)).toBe(true);
    }
  });

  it('finishes a load that stopped before the promises, without making anything twice', async () => {
    expect((await load({ stopAfter: 'links' })).stopped).toBe('links');
    expect(store.commitments.size).toBe(0);
    const r = await load();                       // "Load demo data" again
    expect(r.done).toBe(true);
    expect(jiraState.issues).toHaveLength(20);    // no second set of tasks
    expect(store.commitments.size).toBe(SCENARIO.COMMITMENTS.length);
    expect(await load()).toMatchObject({ error: expect.stringContaining('already exists') });
  });

  it('still records a promise when Jira refuses its source comment', async () => {
    jiraState.failCommentsOnce = true;
    await load({ stopAfter: 'people' });
    jiraState.failCommentsOnce = true;
    const r = await load();
    expect(r.done).toBe(true);
    expect(store.commitments.size).toBe(SCENARIO.COMMITMENTS.length);
    expect([...store.commitments.values()].some((c) => c.sourceRef.kind === 'issue')).toBe(true);
  });
});
