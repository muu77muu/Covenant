import { describe, it, expect, vi } from 'vitest';

// Team leads: a lead of either team of a promise has authority over it; nobody else gains any.
vi.mock('@forge/api', () => ({ default: { asUser: () => ({ requestJira: async () => ({ ok: true, json: async () => ({ permissions: {} }) }) }) },
  route: () => '' }));
vi.mock('../store.js', () => ({ teamLeads: vi.fn(async () => ({ backend: { name: 'Backend', leads: ['lena'] } })) }));
const { isTeamLeadFor, hasAuthority, canConfirm } = await import('../permissions.js');

const promise = { id: 'c1', projectKey: 'ORB', providerTeam: 'Frontend', recipientTeam: 'Backend', ownerId: 'fay' };

describe('team leads', () => {
  it('lets a lead of the waiting or promising team act on the promise', async () => {
    expect(await isTeamLeadFor(promise, 'lena')).toBe(true);
    expect(await hasAuthority(promise, 'lena')).toBe(true);
    expect(await canConfirm('lena', promise)).toBe(true);
  });
  it('gives nothing to someone who leads no team of it, or for decisions', async () => {
    expect(await hasAuthority(promise, 'sam')).toBe(false);
    expect(await hasAuthority({ ...promise, providerTeam: 'Design', recipientTeam: 'QA' }, 'lena')).toBe(false);
    expect(await isTeamLeadFor({ ...promise, type: 'decision' }, 'lena')).toBe(false);
    expect(await canConfirm('fay', promise)).toBe(true);   // the owner, as before
  });
});
