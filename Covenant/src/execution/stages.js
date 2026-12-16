import api, { route } from '@forge/api';
import { getCommitment, putCommitment } from '../adapters/store.js';
import { reevaluate } from '../triggers/evaluate.js';

// The individual steps of executing an approved recovery. execute.js runs them in order, records
// each result on the intervention, and resumes from the first unfinished stage after a failure.
// Writes run as the app: a person with edit rights already approved this exact change.
//
// Covenant never edits due dates or scope on its own. It creates a tracked task for the team to carry
// out the change, links it to the deliverable, and records the change against the commitment.

const jira = async (path, method = 'GET', body) => {
  const res = await api.asApp().requestJira(path, {
    method, headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} failed (${res.status}): ${await res.text()}`);
  return res.status === 204 ? null : res.json().catch(() => null);
};

const adf = (text) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

// One-line, human-readable description of the approved change.
export function describeChange(o, c) {
  switch (o.type) {
    case 'RESCHEDULE':       return `Reschedule ${o.issueKey} to ${o.newDate}`;
    case 'DECOUPLE':         return `Decouple ${o.toKey} from ${o.fromKey} so work can start before ${o.fromKey} lands`;
    case 'REQUEST_APPROVAL': return `Request approval (${(o.approvals ?? []).join(', ') || 'approver to be named'}) for ${c.deliverableIssueKey}`;
    case 'REDUCE_SCOPE':     return `Reduce scope of ${o.issueKey ?? c.deliverableIssueKey}`;
    case 'CUSTOMER_RELEASE': return `Customer release of ${o.component ?? c.deliverableIssueKey}`;
    default:                 return `Recovery action ${o.type}`;
  }
}

const doneOutput = (iv, name) => iv.stages.find((s) => s.name === name && s.state === 'done')?.out;

const STAGE_FNS = {
  // Creates the follow-up task. The execution id goes in a label, so a retry after a partial
  // failure finds the task it already created instead of creating a second one.
  async createTask(iv, c, executionId) {
    const label = `covenant-exec-${executionId}`;
    const jql = `project = "${c.projectKey}" AND labels = "${label}"`;
    const found = await jira(route`/rest/api/3/search/jql?${new URLSearchParams({ jql, fields: 'key', maxResults: '1' })}`);
    if (found?.issues?.length) return { taskKey: found.issues[0].key, reused: true };

    const created = await jira(route`/rest/api/3/issue`, 'POST', { fields: {
      project: { key: c.projectKey }, issuetype: { name: 'Task' },
      summary: `Covenant recovery: ${describeChange(iv.change, c)}`.slice(0, 250),
      labels: ['covenant-recovery', label],
      description: adf(`Approved recovery for the commitment "${c.statement ?? c.id}" on ${c.deliverableIssueKey}. `
        + `Execution id ${executionId}.`),
    } });
    return { taskKey: created.key };
  },

  async linkTask(iv, c) {
    const { taskKey } = doneOutput(iv, 'createTask');
    await jira(route`/rest/api/3/issueLink`, 'POST', {
      type: { name: 'Relates' }, inwardIssue: { key: taskKey }, outwardIssue: { key: c.deliverableIssueKey } });
    return { linked: taskKey };
  },

  async comment(iv, c, executionId) {
    const { taskKey } = doneOutput(iv, 'createTask');
    const note = iv.evaluation?.requiresRenegotiation
      ? ' This changes the deliverable date, so the commitment must be renegotiated with the recipient team.' : '';
    await jira(route`/rest/api/3/issue/${c.deliverableIssueKey}/comment`, 'POST', {
      body: adf(`Covenant: approved recovery "${describeChange(iv.change, c)}" is being carried out in ${taskKey} `
        + `(execution ${executionId}).${note}`) });
    return { commented: true };
  },

  // Records the intervention on the commitment. The committed date itself is never changed here:
  // that needs an explicit renegotiation with the recipient team.
  async updateCommitment(iv, c, executionId) {
    const fresh = (await getCommitment(c.id)) ?? c;
    const history = (fresh.history ?? []).filter((h) => h.executionId !== executionId);  // idempotent on retry
    history.push({ type: 'intervention', interventionId: iv.id, executionId, change: describeChange(iv.change, c),
      taskKey: doneOutput(iv, 'createTask')?.taskKey, at: new Date().toISOString() });
    const renegotiationPending = Boolean(fresh.renegotiationPending || iv.evaluation?.requiresRenegotiation);
    await putCommitment({ ...fresh, history, renegotiationPending });
    return { renegotiationPending };
  },

  async reevaluate(iv, c) {
    const updated = await reevaluate(c.id);
    return { risk: updated?.risk ?? 'unknown' };
  },
};

export async function runStage(stage, iv, c, executionId) {
  const fn = STAGE_FNS[stage];
  if (!fn) throw new Error(`unknown stage ${stage}`);
  return fn(iv, c, executionId);
}
