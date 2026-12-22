import React from 'react';
import ForgeReconciler from '@forge/react';
import { Board } from './board/Board.jsx';

// "Covenant cross-team commitments" project page: the operator board scoped to this project
// (map, filters, commitments, New commitment). Backend: src/resolvers/inbox.js + board.js.

// Demo controls for project admins. They sit in the board's "More" menu, away from the everyday
// actions; clearing asks for confirmation first, because it deletes the demo issues.
const demoActions = ({ run, runSteps }) => [
  { key: 'seed', label: 'Load demo data', onClick: () => runSteps('seedDemo',
    (r) => (r.step === 'issues' ? (r.resumed ? 'The demo tasks are already there. Finishing the load…' : `Created ${r.created.length} tasks. Linking them…`)
      : r.step === 'links' ? `Added ${r.links} Blocks links and the comments behind each slip. Assigning the tasks…`
        : r.step === 'people' ? `Tasks assigned${r.partner ? ' (QA, frontend and support to a second project member)' : ''}. Recording promises…`
          : r.step === 'commitments' ? (r.recorded < r.total ? `Recorded ${r.recorded} of ${r.total} promises…` : 'Promises recorded. Scoring them against Jira…')
            : `Scored ${r.offset} of ${r.total} promises…`),
    (r) => `Demo loaded: Orbit v3.0 (usage-based billing), built by six roles that also keep v2.x running. `
      + `20 tasks and ${r.total} promises between the roles, the hosting provider and customers, with one circular dependency `
      + 'and two Blocks links still without a promise. The map is ready on the Map tab. If a second person was picked, log in '
      + 'as them too: each of you has promises, a change to answer and a proposal to confirm.') },
  { key: 'clear', label: 'Clear demo data',
    confirm: { title: 'Clear the demo data?', label: 'Clear demo data',
      text: 'This deletes the demo issues in this project (labelled covenant-demo), every promise on them and the demo decisions. Your own issues, and promises on them, are kept. You can load the demo again afterwards.' },
    onClick: () => run('clearDemo', undefined, (r) =>
      `Demo cleared: ${r.deletedIssues.length} issue(s), ${r.commitments} commitment(s), ${r.decisions} decision(s) removed.`
      + (r.failedIssues.length ? ` Could not delete ${r.failedIssues.join(', ')}; delete them by hand.` : '')) },
];

const App = () => (
  <Board adminActions={demoActions} />
);

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
