import { listProjects, commitmentsForProject } from '../adapters/store.js';
import { setConnection, publishCommitments } from '../adapters/graphConnector.js';

// onConnectionChange for the Covenant Teamwork Graph connector (graph:connector in manifest.yml).
//
// Forge calls this when a site admin connects, updates or disconnects the connector in Atlassian
// Administration → Apps → Connected apps → Covenant → Connections. Forge passes the request
// directly as the first argument: { action: 'CREATED' | 'UPDATED' | 'DELETED', connectionId, ... }.
//
//   CREATED / UPDATED  remember the connection id, then send every promise (a full sync)
//   DELETED            forget the connection. Atlassian removes the ingested objects itself.
export async function handler(request) {
  const { action, connectionId } = request ?? {};
  if (action === 'DELETED') {
    await setConnection(null);
    console.log('Covenant: Teamwork Graph connection removed');
    return { success: true };
  }
  if (!connectionId) return { success: false, message: 'No connection id in the request.' };
  await setConnection(connectionId);

  const all = [];
  for (const projectKey of await listProjects()) all.push(...(await commitmentsForProject(projectKey)));
  const result = await publishCommitments(all, { force: true });
  console.log(`Covenant: Teamwork Graph full sync: ${result.sent} sent, ${result.rejected} rejected of ${all.length}`);
  return result.error && !result.sent
    ? { success: false, message: `Could not send promises to Teamwork Graph: ${result.error}` }
    : { success: true };
}
