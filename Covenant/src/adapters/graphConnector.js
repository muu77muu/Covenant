import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { graph } from '@forge/teamwork-graph';
import { commitmentDocument, documentFingerprint, involvedPeople, OBJECT_TYPE, OBJECT_PREFIX } from '../engine/graphDocument.js';

// Writes Covenant's promises INTO Teamwork Graph (the `graph:connector` module in manifest.yml),
// so they show up in Rovo Search and Rovo Chat next to the Jira work items they are about.
//
// How it is switched on: a site admin opens Atlassian Administration → Apps → Connected apps →
// Covenant → Connections and clicks Connect. Forge then calls onConnectionChange
// (src/triggers/graphConnection.js), which stores the connection id here and sends every promise.
// From then on each save of a commitment (store.putCommitment) sends that one promise again,
// but only when something searchable changed (a fingerprint per promise is kept in KVS).
//
// Nothing here may break Covenant: with no connection every function returns at once, and graph
// errors are logged and reported, never thrown.

const CONNECTION_KEY = 'covenant:twg-connection';     // { connectionId, at }
const SITE_KEY = 'covenant:site-url';
const MAPPED_KEY = 'covenant:twg-mapped-users';       // account ids already mapped for this connection
const hashKey = (id) => `covenant:twg-hash:${id}`;
const BATCH = 100;                                    // setObjects / deleteObjectsByExternalId limit

// Cached for the life of one function invocation (Forge may reuse it for a few calls).
let connectionCache;
let siteCache;

export async function getConnection() {
  if (connectionCache === undefined) connectionCache = (await kvs.get(CONNECTION_KEY)) ?? null;
  return connectionCache;
}

export async function setConnection(connectionId) {
  connectionCache = connectionId ? { connectionId, at: new Date().toISOString() } : null;
  if (connectionCache) await kvs.set(CONNECTION_KEY, connectionCache);
  else await kvs.delete(CONNECTION_KEY);
  await kvs.delete(MAPPED_KEY);   // a new connection starts with no user mappings
}

// Forge variable TWG_SHARE_WITH_WORKSPACE=true lets everyone on the site find promises in Rovo.
// Default: only the people involved in each promise.
const shareWithWorkspace = () => String(process.env.TWG_SHARE_WITH_WORKSPACE ?? '').toLowerCase() === 'true';

// https://<site>.atlassian.net, for links from Rovo results back to the deliverable.
async function siteUrl() {
  if (siteCache !== undefined) return siteCache;
  siteCache = (await kvs.get(SITE_KEY)) ?? null;
  if (!siteCache) {
    try {
      const res = await api.asApp().requestJira(route`/rest/api/3/serverInfo`);
      if (res.ok) { siteCache = (await res.json()).baseUrl ?? null; if (siteCache) await kvs.set(SITE_KEY, siteCache); }
    } catch { siteCache = null; }
  }
  return siteCache;
}

// Tells the graph that external user id X is Atlassian account X, once per account and connection,
// so USER permissions on the objects resolve to the right people.
async function mapPeople(connectionId, accountIds) {
  const done = new Set((await kvs.get(MAPPED_KEY)) ?? []);
  const todo = accountIds.filter((id) => !done.has(id));
  if (!todo.length) return;
  const now = Date.now();
  const res = await graph.mapUsers({ connectionId,
    directMappings: todo.map((id) => ({ externalId: id, accountId: id, updateSequenceNumber: now, updatedAt: now })) });
  const failed = new Set((res.results?.failures?.directMappings ?? []).map((f) => f.externalId));
  if (!res.success) console.error('Covenant: Teamwork Graph user mapping failed', res.error);
  for (const id of todo) if (res.success && !failed.has(id)) done.add(id);
  await kvs.set(MAPPED_KEY, [...done].slice(-2000));
}

// Sends promises to the graph. force: send even when the fingerprint is unchanged (full sync).
// Returns { sent, skipped, rejected, error? }.
export async function publishCommitments(commitments, { force = false } = {}) {
  const conn = await getConnection();
  if (!conn || !commitments.length) return { sent: 0, skipped: commitments.length, rejected: 0 };
  const opts = { siteUrl: await siteUrl(), shareWithWorkspace: shareWithWorkspace() };
  const pending = [];
  for (const c of commitments) {
    if (!c?.id || !c.deliverableIssueKey) continue;
    const doc = commitmentDocument(c, opts);
    const hash = documentFingerprint(doc);
    if (!force && (await kvs.get(hashKey(c.id))) === hash) continue;
    pending.push({ c, doc, hash });
  }
  if (!pending.length) return { sent: 0, skipped: commitments.length, rejected: 0 };

  try {
    if (!opts.shareWithWorkspace) await mapPeople(conn.connectionId, [...new Set(pending.flatMap((p) => involvedPeople(p.c)))]);
  } catch (e) { console.error('Covenant: Teamwork Graph user mapping failed', e); }

  let sent = 0;
  let rejected = 0;
  let error;
  for (let i = 0; i < pending.length; i += BATCH) {
    const batch = pending.slice(i, i + BATCH);
    try {
      const res = await graph.setObjects({ connectionId: conn.connectionId, objects: batch.map((p) => p.doc),
        properties: { source: 'covenant' } });
      // A call can succeed overall and still reject single objects: check both.
      const bad = new Set((res.results?.rejected ?? []).map((r) => String(r.key?.entityId ?? '')));
      if (!res.success || bad.size) {
        console.error('Covenant: Teamwork Graph setObjects problem', { error: res.error, rejected: res.results?.rejected });
      }
      if (!res.success) { error = res.error ?? 'setObjects failed'; rejected += batch.length; continue; }
      for (const p of batch) {
        if (bad.has(p.doc.id)) { rejected += 1; continue; }
        await kvs.set(hashKey(p.c.id), p.hash);   // only remembered once the graph accepted it
        sent += 1;
      }
    } catch (e) {
      error = String(e?.message ?? e);
      rejected += batch.length;
      console.error('Covenant: Teamwork Graph setObjects failed', e);
    }
  }
  return { sent, skipped: commitments.length - pending.length, rejected, ...(error ? { error } : {}) };
}

// One promise, from store.putCommitment. Never throws.
export async function publishCommitment(c) {
  try { return await publishCommitments([c]); }
  catch (e) { console.error('Covenant: publishing to Teamwork Graph failed', e); return { sent: 0, rejected: 1 }; }
}

// Removes promises from the graph (deleted commitments, cleared demo data). Never throws.
export async function unpublishCommitments(ids) {
  try {
    const conn = await getConnection();
    for (const id of ids) await kvs.delete(hashKey(id));
    if (!conn || !ids.length) return { removed: 0 };
    for (let i = 0; i < ids.length; i += BATCH) {
      const res = await graph.deleteObjectsByExternalId({ connectionId: conn.connectionId, objectType: OBJECT_TYPE,
        externalIds: ids.slice(i, i + BATCH).map((id) => `${OBJECT_PREFIX}${id}`) });
      if (!res.success) console.error('Covenant: Teamwork Graph delete failed', res.error);
    }
    return { removed: ids.length };
  } catch (e) {
    console.error('Covenant: Teamwork Graph delete failed', e);
    return { removed: 0, error: String(e?.message ?? e) };
  }
}
