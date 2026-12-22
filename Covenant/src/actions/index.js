import { evaluateOptionCore, submitProposalCore } from './core.js';
import { investigateCore, captureCore } from './investigate.js';
import { executeApproved } from '../execution/execute.js';
import { cloudIdFrom } from '../adapters/teamworkGraph.js';
import { teamDependenciesCore } from './teams.js';
import { attentionCore, confirmCommitmentCore, resolveCommitment, simulateSlipCore, suggestCore, deliveryEvidenceCore,
  proposeChangeAction, respondToChangeAction, setConfidenceAction, nudgeOwnerCore, previewChangeAction } from './agent.js';

// Rovo action handlers are plain Forge functions: the inputs arrive in `payload` and the calling
// user is in the second argument's `principal` (unlike resolvers, which get `context.accountId`).
// The third argument carries the site's cloud id (payload.context in Rovo, or installContext),
// which Teamwork Graph needs to build work item ARIs.
const safe = (fn) => async (payload, context) => {
  try { return await fn(payload, context?.principal?.accountId, cloudIdFrom(payload?.context, context)); }
  catch (e) { return { error: String(e.message ?? e) }; }   // the agent sees a readable error, not a crash
};

export const investigate = safe((p, who, cloudId) => investigateCore(p.issueKey, who, cloudId));
export const capture     = safe((p, who) => captureCore(p, who));
export const evaluate    = safe((p, who) => evaluateOptionCore(p, who));
export const submit      = safe((p, who) => submitProposalCore(p, who));
export const execute     = safe((p, who) => executeApproved(p.executionId, who));
export const teamDependencies = safe((p) => teamDependenciesCore(p));

// Actions for the rest of a promise's life (see src/actions/agent.js for what each one does).
export const attention       = safe((p, who) => attentionCore(p, who));
export const suggest         = safe((p) => suggestCore(p));
export const confirm         = safe(async (p, who) => confirmCommitmentCore(await resolveCommitment(p), who));
export const deliveryEvidence = safe((p, who, cloudId) => deliveryEvidenceCore(p, cloudId));
export const confidence      = safe((p, who) => setConfidenceAction(p, who));
export const simulateSlip    = safe((p) => simulateSlipCore(p));
export const proposeChange   = safe((p, who) => proposeChangeAction(p, who));
export const respondToChange = safe((p, who) => respondToChangeAction(p, who));
export const nudge           = safe((p, who) => nudgeOwnerCore(p, who));
export const previewChange   = safe((p, who) => previewChangeAction(p, who));
