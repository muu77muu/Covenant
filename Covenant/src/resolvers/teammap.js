import Resolver from '@forge/resolver';
import { teamMapCore } from '../actions/teams.js';

// Backend for the "Covenant team dependencies" global page (src/frontend/teammap.jsx).
const resolver = new Resolver();

resolver.define('getTeamMap', async () => {
  try { return await teamMapCore(); }
  catch (e) { return { error: String(e.message ?? e) }; }
});

export const handler = resolver.getDefinitions();
