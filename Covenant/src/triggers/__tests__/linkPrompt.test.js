import { describe, it, expect, vi, beforeEach } from 'vitest';

// The new-link prompt with Jira and storage replaced by fakes: which links get a comment, and only once.
const state = { issues: [], commitments: [], dismissed: [], prompted: new Set(), comments: [] };
vi.mock('../../adapters/jiraSearch.js', () => ({ searchIssues: vi.fn(async () => state.issues) }));
vi.mock('../../adapters/store.js', () => ({
  commitmentsForProject: vi.fn(async () => state.commitments),
  dismissedSuggestions: vi.fn(async () => state.dismissed),
  markLinkPrompted: vi.fn(async (p, id) => { if (state.prompted.has(id)) return false; state.prompted.add(id); return true; }),
}));
vi.mock('../notify.js', () => ({ promptForPromise: vi.fn(async (s, w) => { state.comments.push({ on: s.deliverable, owner: s.ownerId, waiting: w }); return true; }) }));

const { promptForNewLink } = await import('../linkPrompt.js');

const issue = (key, team, assignee, blocks = []) => ({ key, summary: key, projectKey: 'ORB', team, labels: [], resolved: false,
  dueDate: '2027-01-10', assignee: { accountId: assignee, displayName: assignee }, blocks });
const blocksLink = { sourceIssueId: '1', destinationIssueId: '2', issueLinkType: { name: 'Blocks' } };

beforeEach(() => {
  Object.assign(state, { issues: [issue('ORB-1', 'Backend', 'ana', ['ORB-2']), issue('ORB-2', 'Frontend', 'ben')],
    commitments: [], dismissed: [], prompted: new Set(), comments: [] });
});

describe('prompt for a promise when a Blocks link is added', () => {
  it('comments once on the blocking task, mentioning both assignees', async () => {
    expect(await promptForNewLink(blocksLink)).toEqual({ prompted: 'ORB-1>ORB-2' });
    expect(state.comments).toEqual([{ on: 'ORB-1', owner: 'ana', waiting: 'ben' }]);
    expect(await promptForNewLink(blocksLink)).toEqual({ skipped: 'already prompted' });
    expect(state.comments).toHaveLength(1);
  });
  it('stays quiet for other link types, one team, a covered link or a dismissed one', async () => {
    expect((await promptForNewLink({ ...blocksLink, issueLinkType: { name: 'Relates' } })).skipped).toBeTruthy();
    state.issues[1].team = 'Backend';
    expect((await promptForNewLink(blocksLink)).skipped).toBeTruthy();
    state.issues[1].team = 'Frontend';
    state.commitments = [{ deliverableIssueKey: 'ORB-1', dependentIssueKeys: ['ORB-2'], providerTeam: 'Backend', recipientTeam: 'Frontend' }];
    expect((await promptForNewLink(blocksLink)).skipped).toBeTruthy();
    state.commitments = []; state.dismissed = ['ORB-1>ORB-2'];
    expect((await promptForNewLink(blocksLink)).skipped).toBeTruthy();
    expect(state.comments).toHaveLength(0);
  });
});
