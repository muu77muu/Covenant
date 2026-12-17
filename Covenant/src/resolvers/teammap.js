import Resolver from '@forge/resolver';
import { defineBoard } from './board.js';

// Backend for the "Covenant team dependencies" global page (src/frontend/teammap.jsx):
// the operator board across every project.
const resolver = new Resolver();
defineBoard(resolver, () => null);

export const handler = resolver.getDefinitions();
