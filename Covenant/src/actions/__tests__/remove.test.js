import { describe, it, expect, vi, beforeEach } from 'vitest';

// Archive, restore and delete: who may do them, and what happens to the record.
const state = { admin: false, saved: [], deleted: [], rescored: [] };
vi.mock('../../adapters/permissions.js', () => ({ isProjectAdmin: vi.fn(async () => state.admin) }));
vi.mock('../../adapters/store.js', () => ({
  listProjects: vi.fn(async () => ['ORB']),
  commitmentsForProject: vi.fn(async () => [{ id: 'down', upstream: [{ id: 'c1' }] }, { id: 'other', upstream: [] }]),
  putCommitment: vi.fn(async (c) => state.saved.push(structuredClone(c))),
  deleteCommitment: vi.fn(async (c) => state.deleted.push(c.id)),
}));
vi.mock('../../triggers/evaluate.js', () => ({ reevaluate: vi.fn(async (id) => state.rescored.push(id)) }));

const { archiveCommitmentCore, restoreCommitmentCore, deleteCommitmentCore } = await import('../remove.js');
const promise = () => ({ id: 'c1', projectKey: 'ORB', deliverableIssueKey: 'ORB-1', history: [] });

beforeEach(() => Object.assign(state, { admin: false, saved: [], deleted: [], rescored: [] }));

describe('archiving promises', () => {
  it('refuses anyone who is not a project admin', async () => {
    expect((await archiveCommitmentCore(promise(), 'member')).error).toMatch(/Only an administrator/);
    expect(state.saved).toHaveLength(0);
  });
  it('archives with who, when and why, keeps the history, and re-scores promises waiting on it', async () => {
    state.admin = true;
    const c = promise();
    expect((await archiveCommitmentCore(c, 'admin', 'Duplicate of ORB-2')).ok).toBe(true);
    expect(c.archived).toMatchObject({ by: 'admin', reason: 'Duplicate of ORB-2' });
    expect(c.history.at(-1)).toMatchObject({ type: 'archived', by: 'admin' });
    expect(state.rescored).toEqual(['down']);
  });
  it('restores, and deletes only what is archived', async () => {
    state.admin = true;
    const c = promise();
    expect((await deleteCommitmentCore(c, 'admin')).error).toMatch(/Archive the promise first/);
    await archiveCommitmentCore(c, 'admin');
    expect((await restoreCommitmentCore(c, 'admin')).ok).toBe(true);
    expect(c.archived).toBeUndefined();
    await archiveCommitmentCore(c, 'admin');
    expect((await deleteCommitmentCore(c, 'admin')).ok).toBe(true);
    expect(state.deleted).toEqual(['c1']);
  });
});
