import React from 'react';
import ForgeReconciler from '@forge/react';
import { Board } from './board/Board.jsx';

// "Covenant team dependencies" global page (Apps menu): the operator board across every project.
// Backend: src/resolvers/teammap.js + board.js.

const App = () => (
  <Board />
);

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
