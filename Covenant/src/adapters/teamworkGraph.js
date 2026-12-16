import api, { route } from '@forge/api';

// Teamwork Graph (TWG) adds the context that Jira's own fields do not hold about a deliverable:
//   - which Atlassian team owns the work item ("who's doing what"), and
//   - whether code is actually moving on it: branches, commits and builds linked from GitHub,
//     Bitbucket, GitLab and other connected tools.
//
// New apps may only run *persisted* Cypher queries: each query is registered once against this app
// (TWG Labs query builder, or the registration endpoint) and called at runtime by its query key.
// The Cypher text for both queries is in /Covenant/twg/. The keys come from Forge environment
// variables, so nothing site-specific lives in the code:
//   forge variables set TWG_TEAMS_QUERY_KEY <key>
//   forge variables set TWG_ACTIVITY_QUERY_KEY <key>
//
// TWG can only be called AS THE USER (never as the app), and results are permission-filtered for
// that user. So this runs from the issue panel and from Rovo actions, not from background triggers,
// and it never feeds the risk model: it is evidence shown next to the risk, not an input to it.
//
// Every function here returns a result instead of throwing: missing TWG context must never break
// the panel or the agent.

// One GraphQL document serves both queries: it runs a persisted query by key and returns each
// result column as a node or a list of nodes.
const CUSTOM_QUERY = `
query covenant_customQuery($queryKey: String!, $queryParams: CypherRequestParams) {
  customQuery(queryKey: $queryKey, queryParams: $queryParams, first: 25) {
    edges {
      node {
        columns {
          key
          value {
            __typename
            ... on CypherQueryResultNode {
              id
              data { __typename ... on AtlassianTeam { id displayName } }
            }
            ... on CypherQueryResultListNode {
              nodes { id data { __typename ... on AtlassianTeam { id displayName } } }
            }
          }
        }
      }
    }
    pageInfo { hasNextPage }
  }
}`;

// Object types returned by the delivery-activity query, and the label used for each.
const ACTIVITY_TYPES = { ExternalBranch: 'branches', ExternalCommit: 'commits', ExternalBuild: 'builds' };

export const queryKeys = () => ({
  teams: process.env.TWG_TEAMS_QUERY_KEY || null,
  activity: process.env.TWG_ACTIVITY_QUERY_KEY || null,
});

// ARI of a Jira work item, the id TWG uses for it: ari:cloud:jira:<cloudId>:issue/<issueId>
export const workItemAri = (cloudId, issueId) => `ari:cloud:jira:${cloudId}:issue/${issueId}`;

// The site's cloud id. Resolvers get it as context.cloudId; Rovo actions get it in
// payload.context.cloudId; every function also has installContext ("ari:cloud:jira::site/<cloudId>").
export function cloudIdFrom(...sources) {
  for (const s of sources) {
    if (s?.cloudId) return s.cloudId;
    const m = /site\/([0-9a-f-]+)/i.exec(s?.installContext ?? '');
    if (m) return m[1];
  }
  return null;
}

// Flattens a customQuery response into the list of result nodes ({ id, data }).
export function nodesFrom(json) {
  const out = [];
  for (const edge of json?.data?.customQuery?.edges ?? []) {
    for (const col of edge?.node?.columns ?? []) {
      const v = col?.value;
      if (!v) continue;
      if (Array.isArray(v.nodes)) out.push(...v.nodes.filter(Boolean));
      else if (v.data || v.id) out.push(v);
    }
  }
  return out;
}

// Turns the two query results into the summary the panel and the agent show.
export function summarize(teamNodes, activityNodes, activityTruncated) {
  const seen = new Set();
  const owningTeams = [];
  for (const n of teamNodes) {
    const id = n.data?.id ?? n.id;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    owningTeams.push({ id, name: n.data?.displayName ?? null });
  }
  let activity = null;
  if (activityNodes) {
    activity = { branches: 0, commits: 0, builds: 0, truncated: Boolean(activityTruncated) };
    for (const n of activityNodes) {
      const label = ACTIVITY_TYPES[n.data?.__typename];
      if (label) activity[label] += 1;
    }
    activity.total = activity.branches + activity.commits + activity.builds;
  }
  return { owningTeams, activity };
}

// Runs one persisted query as the current user. Returns { nodes, truncated } or { error }.
async function runQuery(queryKey, ari) {
  try {
    const res = await api.asUser().requestTeamworkGraph(CUSTOM_QUERY, { queryKey, queryParams: { id: ari } });
    const json = await res.json();
    if (json?.errors?.length) return { error: String(json.errors[0]?.message ?? 'Teamwork Graph error') };
    return { nodes: nodesFrom(json), truncated: Boolean(json?.data?.customQuery?.pageInfo?.hasNextPage) };
  } catch (e) {
    return { error: String(e?.message ?? e) };
  }
}

// Looks up a Jira issue's numeric id AS THE USER (TWG ARIs use the id, not the key).
async function issueIdFor(issueKey) {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary`);
  return res.ok ? (await res.json()).id : null;
}

// Teamwork Graph context for one Jira issue:
//   { source: 'teamwork_graph', configured, owningTeams: [{ id, name }],
//     activity: { branches, commits, builds, total, truncated } | null, errors?: [] }
export async function deliveryContext({ cloudId, issueKey, issueId }) {
  const keys = queryKeys();
  const base = { source: 'teamwork_graph', issueKey };
  if (!keys.teams && !keys.activity) {
    return { ...base, configured: false,
      note: 'Teamwork Graph query keys are not set (TWG_TEAMS_QUERY_KEY, TWG_ACTIVITY_QUERY_KEY).' };
  }
  if (!cloudId) return { ...base, configured: true, errors: ['cloud id unavailable in this context'] };
  const id = issueId ?? (await issueIdFor(issueKey));
  if (!id) return { ...base, configured: true, errors: [`${issueKey} is not visible to you`] };

  const ari = workItemAri(cloudId, id);
  const [teams, activity] = await Promise.all([
    keys.teams ? runQuery(keys.teams, ari) : null,
    keys.activity ? runQuery(keys.activity, ari) : null,
  ]);
  const errors = [teams?.error, activity?.error].filter(Boolean);
  const summary = summarize(teams?.nodes ?? [], activity?.nodes ?? null, activity?.truncated);
  return { ...base, configured: true, ...summary, ...(errors.length ? { errors } : {}) };
}
