import React from 'react';
import ForgeReconciler from '@forge/react';
import { Board } from './board/Board.jsx';

// "Covenant team dependencies" global page (Apps menu): the operator board across every project.
// Backend: src/resolvers/teammap.js + board.js.

const App = () => (
  <Board title="Team dependencies"
    intro="Who has promised what to whom across every Jira project, how healthy those promises are, and which promises depend on other promises." />
);

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
