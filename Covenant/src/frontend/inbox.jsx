import React from 'react';
import ForgeReconciler, { Button } from '@forge/react';
import { Board } from './board/Board.jsx';

// "Covenant cross-team commitments" project page: the operator board scoped to this project
// (map, filters, commitments, New commitment). Backend: src/resolvers/inbox.js + board.js.

const demoActions = ({ busy, run, runSteps }) => [
  <Button key="seed" isDisabled={busy} onClick={() => runSteps('seedDemo',
    (r) => (r.step === 'issues' ? `Created ${r.created.length} tasks and ${r.links} dependency links. Recording commitments…`
      : r.step === 'commitments' ? 'Commitments recorded. Scoring them against Jira…'
        : `Scored ${r.offset} of ${r.total} commitments…`),
    (r) => `Demo loaded: the Checkout v2 pilot for Acme Retail, 20 tasks and ${r.total} commitments between internal teams, `
      + 'a payment vendor, a partner bank, a pen-test firm and the customer. Start with "Needs attention" and the Map tab.')}>
    Load demo data
  </Button>,
  <Button key="clear" appearance="subtle" isDisabled={busy} onClick={() => run('clearDemo', undefined, (r) =>
    `Demo cleared: ${r.deletedIssues.length} issue(s), ${r.commitments} commitment(s), ${r.decisions} decision(s) removed.`
    + (r.failedIssues.length ? ` Could not delete ${r.failedIssues.join(', ')}; delete them by hand.` : ''))}>
    Clear demo data
  </Button>,
];

const App = () => (
  <Board title="Cross-team commitments"
    intro="Every promise this project's teams made to other teams, or received from them: who owes what to whom, what is at risk and what needs a decision."
    adminActions={demoActions} />
);

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
