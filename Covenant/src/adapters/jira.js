import api, { route } from '@forge/api';

const FIELDS = 'duedate,timeestimate,resolutiondate,issuelinks,labels,components,project,status,updated,statuscategorychangedate,fixVersions';
const HOURS_PER_DAY = 8;

const client = (as) => (as === 'user' ? api.asUser() : api.asApp());

// Jira's built-in "Team" field (Atlassian Teams) is a custom field whose id differs per site.
// Look it up once per function run; null when the site has no such field.
const TEAM_FIELD_TYPE = 'com.atlassian.jira.plugin.system.customfieldtypes:atlassian-team';
let teamFieldPromise;
export function teamFieldId() {
  teamFieldPromise ??= api.asApp().requestJira(route`/rest/api/3/field`)
    .then(async (res) => (res.ok ? (await res.json()).find((f) => f.schema?.custom === TEAM_FIELD_TYPE)?.id ?? null : null))
    .catch(() => null);
  return teamFieldPromise;
}

// The Team field's value shape is not formally documented, so read it defensively.
export function teamFromField(v) {
  if (!v || typeof v !== 'object') return null;
  const name = v.name ?? v.title ?? v.displayName ?? v.value ?? null;
  return name ? { id: v.id ?? null, name: String(name) } : null;
}

// When the issue was delivered. Many projects move issues to a Done status without setting a
// resolution, so a Done status counts too, dated when it entered the Done category.
export function resolvedOn(f) {
  if (f.resolutiondate) return f.resolutiondate.slice(0, 10);
  if (f.status?.statusCategory?.key === 'done') return (f.statuscategorychangedate ?? f.updated ?? '').slice(0, 10) || null;
  return null;
}

export async function fetchIssue(key, as = 'app') {
  const teamField = await teamFieldId();
  const fields = teamField ? `${FIELDS},${teamField}` : FIELDS;
  const res = await client(as).requestJira(route`/rest/api/3/issue/${key}?fields=${fields}`);
  if (!res.ok) return null;                       // 403/404 = not visible in this context
  const { key: k, fields: f } = await res.json();
  return {
    team: teamField ? teamFromField(f[teamField]) : null,
    key: k,
    projectKey: f.project.key,
    dueDate: f.duedate ?? null,
    resolvedOn: resolvedOn(f),
    // 'new' (To Do), 'indeterminate' (In Progress) or 'done': the same three buckets on every board
    statusCategory: f.status?.statusCategory?.key ?? null,
    updatedOn: f.updated ? f.updated.slice(0, 10) : null,
    // Jira releases (fix versions) the deliverable ships in, for the "what if it slips" view
    releases: (f.fixVersions ?? []).filter((v) => !v.released)
      .map((v) => ({ id: v.id, name: v.name, releaseDate: v.releaseDate ?? null })),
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