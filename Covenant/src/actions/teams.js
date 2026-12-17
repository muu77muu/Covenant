import { listProjects, commitmentsForProject } from '../adapters/store.js';
import { redact } from '../adapters/permissions.js';
import { buildTeamMap, mapForTeam } from '../engine/teams.js';

// Upper bound on commitments read for one map, to keep a single request within Forge limits.
const MAX_COMMITMENTS = 500;

// The team dependency map across every project that holds commitments, as the current user may
// see it: records whose source the user cannot view are left out (and counted as hidden).
// Must run in a user context (resolver or Rovo action), because redact() checks access as the user.
export async function teamMapCore() {
  const all = [];
  for (const projectKey of await listProjects()) {
    all.push(...(await commitmentsForProject(projectKey)));
    if (all.length >= MAX_COMMITMENTS) break;
  }
  const visible = (await redact(all.slice(0, MAX_COMMITMENTS))).filter((c) => !c.restricted);
  const map = buildTeamMap(visible);
  return { ...map, totals: { ...map.totals, hidden: Math.min(all.length, MAX_COMMITMENTS) - visible.length,
    truncated: all.length > MAX_COMMITMENTS } };
}

// get-team-dependencies (Rovo action): the whole map, or the part that involves one team.
// Trimmed to what the agent needs, so the response stays small.
export async function teamDependenciesCore({ teamName } = {}) {
  const map = await teamMapCore();
  const edge = (e) => ({ from: e.from, to: e.to, counts: e.counts, nextDue: e.nextDue,
    mostUrgent: e.mostUrgent, commitments: e.commitments.map((c) => ({ commitmentId: c.id,
      statement: c.statement, deliverableIssueKey: c.deliverableIssueKey, committedDate: c.committedDate,
      status: c.status, urgency: c.urgency?.level ?? null })) });
  const chain = (ch) => ({ upstream: ch.upstream, downstream: ch.downstream, viaIssueKey: ch.viaIssueKey });
  if (teamName) {
    const part = mapForTeam(map, teamName);
    if (!part.team) {
      return { teamName, found: false, knownTeams: map.teams.map((t) => t.name),
        note: 'No confirmed commitments involve this team. Check the spelling against knownTeams.' };
    }
    return { teamName: part.team.name, found: true, owes: part.owes.map(edge), owed: part.owed.map(edge),
      chains: part.chains.map(chain), summary: { owes: part.team.owes, owed: part.team.owed } };
  }
  return { teams: map.teams.map((t) => ({ name: t.name, owes: t.owes, owed: t.owed })),
    dependencies: map.edges.map(edge), chains: map.chains.map(chain), totals: map.totals };
}
