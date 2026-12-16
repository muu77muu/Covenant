// Covenant: Atlassian teams that own a Jira work item.
// Register against the Covenant app, parameter `id` of type ARI (required).
// Store the returned key with: forge variables set TWG_TEAMS_QUERY_KEY <queryKey>
MATCH (team:AtlassianTeam)-[:atlassian_team_assigned_jira_work_item]->(item:JiraWorkItem {ari: $id})
RETURN team
