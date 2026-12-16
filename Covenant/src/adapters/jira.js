import api, { route } from '@forge/api';

const FIELDS = 'duedate,timeestimate,resolutiondate,issuelinks,labels,components,project';
const HOURS_PER_DAY = 8;

const client = (as) => (as === 'user' ? api.asUser() : api.asApp());

export async function fetchIssue(key, as = 'app') {
  const res = await client(as).requestJira(route`/rest/api/3/issue/${key}?fields=${FIELDS}`);
  if (!res.ok) return null;                       // 403/404 = not visible in this context
  const { key: k, fields: f } = await res.json();
  return {
    key: k,
    projectKey: f.project.key,
    dueDate: f.duedate ?? null,
    resolvedOn: f.resolutiondate ? f.resolutiondate.slice(0, 10) : null,
    remainingDays: f.timeestimate != null ? Math.ceil(f.timeestimate / 3600 / HOURS_PER_DAY) : null,
    // "Blocks" link: when this issue holds outwardIssue X, this issue blocks X
    blocks: (f.issuelinks ?? [])
      .filter((l) => l.type?.name === 'Blocks' && l.outwardIssue)
      .map((l) => l.outwardIssue.key),
  };
}

// Build the engine graph from the deliverable, at most 3 hops, fetched fresh every time
export async function buildGraph(rootKey, as = 'app', maxDepth = 3) {
  const graph = {};
  let frontier = [rootKey];
  for (let depth = 0; depth <= maxDepth && frontier.length; depth++) {
    const issues = await Promise.all(frontier.filter((k) => !graph[k]).map((k) => fetchIssue(k, as)));
    frontier = [];
    for (const i of issues.filter(Boolean)) { graph[i.key] = i; frontier.push(...i.blocks); }
  }
  return graph;
}