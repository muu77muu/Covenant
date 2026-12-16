// Covenant: code activity linked to a Jira work item (branches, commits, builds from connected tools).
// Register against the Covenant app, parameter `id` of type ARI (required).
// Store the returned key with: forge variables set TWG_ACTIVITY_QUERY_KEY <queryKey>
MATCH (item:JiraWorkItem {ari: $id})-[:jira_work_item_links_external_branch|jira_work_item_links_external_commit|jira_work_item_links_external_build]->(activity)
RETURN activity
