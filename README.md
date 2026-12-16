# Covenant: cross-team commitment tracking for Jira, with a Rovo agent

**Covenant is an Atlassian Forge app for Jira.** It keeps track of the promises one team makes to
another ("Payments will deliver the Payment API to the Mobile team by the 12th") and the decisions that
limit how work may be done ("payments changes reach customers only after security review"). It
follows Jira dependency links to warn when a commitment is at risk. A **Rovo agent** then looks for
a recovery plan that does not break any confirmed decision, and a person approves it before anything
changes in Jira.

>**Category:** Apps for Software Teams ---

## The problem

On teams that depend on each other, a lot of delivery risk is never written down:

- **Commitments stay in comments.** "We'll have the API ready for Mobile by Friday" gets typed into a
  Jira comment and is forgotten. When the API slips, nobody connects the slip to the promise or to the
  Mobile work that is now blocked.
- **Decisions get lost.** The team agreed that payments changes need a security review. Three weeks
  later, under deadline pressure, someone suggests shipping without one.
- **AI suggestions skip the context.** A generic assistant will happily suggest "just release it now".
  It does not know what the team already decided.

Covenant turns these promises and decisions into tracked records in Jira. It works out risk from the
real dependency chain and only proposes recoveries that pass the team's own rules.

## What it does

| | |
|---|---|
| **Capture** | The Rovo agent reads a Jira comment and classifies it as a commitment, a decision, a tentative estimate or not an agreement. Commitments and decisions are saved as *proposals*. |
| **Confirm** | The owner or a project admin confirms each proposal in the issue panel. Covenant ignores unconfirmed records, so the AI can never create an obligation on its own. |
| **Monitor** | Covenant follows "Blocks" links up to 3 hops to see how a late issue delays the work that depends on it. It re-checks risk on every issue or link change and once a day, and posts a Jira comment when a commitment becomes at risk. |
| **Investigate** | Ask the agent "why is this at risk?". It explains the forecast, the slip, the downstream issues that become late and the decisions that apply. |
| **Recover** | The agent tries up to 4 recovery options (reschedule, decouple with mocks, request approval, reduce scope, release). A rules engine checks each option against the confirmed decisions, and a simulation checks whether it actually reduces lateness. Only options that pass both checks can be proposed. |
| **Approve and execute** | A person with edit rights approves the proposal in the panel. Execution creates a linked follow-up task and a comment, and records the change on the commitment. It never moves the committed date: that needs the recipient team's agreement. |

### Safeguards

- **Approval is bound to the state at approval time.** Each approval is single-use, expires after 24
  hours, and is cancelled if the issues or decisions change before it runs.
- **The agent sees only what the user can see.** Agent actions read Jira as the user, and records from
  restricted comments are hidden from users who cannot view the source.
- **Retries do not duplicate work.** If execution fails partway, retrying it resumes from the step that
  failed instead of creating duplicate tasks.
- **Comment text is treated as data.** The agent is told to ignore any instructions inside Jira comments.

## How it uses Atlassian context (the Codegeist theme)

The challenge asks for apps that know *who's doing what, what's already been decided, and what needs to
happen next*. Covenant maps onto that directly:

| Codegeist theme | In Covenant |
|---|---|
| Who's doing what | Commitments with an owner, a recipient team, a deliverable issue and a date |
| What's already been decided | Confirmed decisions, stored as rules the engine can check |
| What needs to happen next | Risk with reasons, affected downstream work, and recovery plans that pass the team's rules |
| Turning data into a decision that moves work | Agent proposes → person approves → Jira task, link and comment are created |

## How it meets the technology requirement

Covenant is built only on **Forge** (UI Kit, Node.js 22 runtime, Forge storage) and integrates with
**Jira** and **Rovo**:

| Forge module | Purpose |
|---|---|
| `rovo:agent` (Covenant Commitments Agent) | Conversational agent: capture, investigate, recover |
| `action` × 5 | Rovo actions the agent calls: `capture-agreement`, `investigate-risk`, `evaluate-recovery-option`, `submit-recovery-proposal`, `execute-approved-recovery` |
| `jira:issuePanel` | "Covenant commitments & decisions" panel: confirm, set forecast, approve/reject proposals |
| `jira:projectPage` | "Covenant cross-team commitments": every commitment in the project, riskiest first, with demo-data loader |
| `trigger` | Re-evaluates risk on Jira issue, comment and issue-link events |
| `scheduledTrigger` | Daily re-evaluation (deadlines passing, forecasts going stale) |
| Forge custom entities (KVS) | Commitments, decisions, proposals and approvals |

Jira REST APIs used: issues, comments, issue links, JQL search, `mypermissions`.
Scopes: `read:jira-work`, `write:jira-work`, `read:jira-user`, `storage:app`.

**Bonus: Best Agents.** The app ships a `rovo:agent` module (the bonus requirement) with five
`action` modules that it calls as tools.

Not entered (yet): Teamwork Graph, MCP and Marketplace bonuses. Covenant reads dependency context
through the Jira REST API, not the Teamwork Graph API.

## Try it (judges)

1. **Install:** `<INSTALLATION LINK — add before submitting>` and install it into a Jira Cloud site with Rovo enabled.
2. Open any Jira software project you administer and choose **Covenant cross-team commitments** in the
   project sidebar.
3. Click **Load demo data**. This creates three linked issues:
   `Payment API` → blocks → `Mobile payment integration` → blocks → `Payment launch`.
   It also creates a proposed commitment ("Payments will deliver the Payment API to Mobile by D+3") and
   two proposed decisions (security review required for customer releases; mocks allowed internally only).
4. Open the **Payment API** issue. In the **Covenant commitments & decisions** panel, confirm the
   commitment and both decisions. The commitment becomes **At risk**: the API is due on D+4, after the
   D+3 promise, and the delay passes down to the Mobile issue.
5. Open Rovo chat, pick **Covenant Commitments Agent** and ask:
   - "Investigate the risk on PAY-1" (use the Payment API's issue key)
   - "Find a recovery plan that respects our decisions"

   Expected result: releasing to customers before security review → **CONFLICT** (blocked by the
   security decision). Decoupling Mobile with internal-only mock endpoints → **ALLOWED** and lowers the
   downstream delay → submitted as a proposal.
6. Back in the panel, **Approve** the proposal and copy the execution id. Ask the agent to "execute
   approved recovery <id>". Covenant creates a linked `Covenant recovery:` task and a comment, then
   re-evaluates the commitment.

Demo video: `<YouTube link — add before submitting>`

## Develop

```bash
cd Covenant
npm install
npm test               # rules engine, dependency and risk tests (vitest)
forge lint
forge deploy --non-interactive -e development
forge install --non-interactive --site <your-site>.atlassian.net --product jira -e development
```

Code layout (`Covenant/src`):

- `engine/`: logic with no Forge calls: decision rules (`rules.js`), dependency propagation
  (`dependencies.js`), risk (`risk.js`), what-if simulation (`simulate.js`)
- `actions/`: Rovo action handlers
- `resolvers/`, `frontend/`: issue panel and project page (UI Kit)
- `execution/`: approval binding and resumable, step-by-step execution
- `triggers/`: event, daily and notification jobs
- `adapters/`: Jira REST, permissions and storage
- `seed/`: demo scenario

## Limitations

- Forecasts come from the owner's forecast (if updated within the last 7 days), otherwise the Jira due
  date. Remaining work comes from the time-tracking estimate.
- Only Jira "Blocks" links are followed, up to 3 hops.
- Recovery execution creates a follow-up task. It does not edit due dates or scope directly.
