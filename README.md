# Covenant: cross-team commitment tracking for Jira, with a Rovo agent

**Covenant is an Atlassian Forge app for Jira.** It keeps track of the promises one team makes to
another ("Payments will deliver the Payment API to the Mobile team by the 12th") and the decisions that
limit how work may be done ("payments changes reach customers only after security review"). It
follows Jira dependency links to warn when a commitment is at risk, and reads **Atlassian's Teamwork
Graph** to show which team owns the work and whether any code is actually moving on it. A **Rovo agent** then looks for
a recovery plan that does not break any confirmed decision, and a person approves it before anything
changes in Jira.

> **Category:** Apps for Software Teams · **Bonus prizes:** Best Agents (Rovo), Best app with Teamwork Graph integration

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
| **Prioritize and escalate** | Each commitment gets an **urgency score** (0–100: critical, high, medium or low) from its criticality, days left, slip, downstream impact and risk state, with the reasons spelled out. The project page sorts by it. Escalations are Jira comments that @mention the person, so Jira notifies them: the owner 5 days before the date, the escalation contact (the project lead unless set) when a commitment is still at risk after 24 hours with no approved fix, and when a high or critical commitment is breached. Each fires once. |
| **Map team dependencies** | Every commitment links a **providing team** and a **waiting team**: set on the commitment, or read from Jira's Team field. The **Covenant team dependencies** page (top-bar **Apps** menu) shows, across all projects, who owes whom with counts on track, at risk and breached, each team's totals, and **commitment chains**: when one team's deliverable blocks another's, the second promise depends on the first. An at-risk upstream promise raises the urgency of the ones that depend on it, and the agent answers "what does Platform owe, and what is at risk?". |
| **Investigate** | Ask the agent "why is this at risk?". It explains the forecast, the slip, the downstream issues that become late and the decisions that apply. Teamwork Graph adds the owning team and the branches, commits and builds linked to the deliverable, so "due in 2 days, no code linked yet" shows up as evidence. |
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
| Who's doing what | Commitments with an owner, a recipient team, a deliverable issue and a date; the owning Atlassian team from Teamwork Graph |
| Is the work actually moving | Branches, commits and builds linked to the deliverable, read from Teamwork Graph (GitHub, Bitbucket, GitLab and other connected tools) |
| What's already been decided | Confirmed decisions, stored as rules the engine can check |
| What needs to happen next | Risk with reasons, affected downstream work, and recovery plans that pass the team's rules |
| Turning data into a decision that moves work | Agent proposes → person approves → Jira task, link and comment are created |

## How it meets the technology requirement

Covenant is built only on **Forge** (UI Kit, Node.js 22 runtime, Forge storage) and integrates with
**Jira**, **Rovo** and **Teamwork Graph**:

| Forge module | Purpose |
|---|---|
| `rovo:agent` (Covenant Commitments Agent) | Conversational agent: capture, investigate, recover |
| `action` × 6 | Rovo actions the agent calls: `capture-agreement`, `investigate-risk`, `evaluate-recovery-option`, `submit-recovery-proposal`, `execute-approved-recovery`, `get-team-dependencies` |
| `jira:issuePanel` | "Covenant commitments & decisions" panel: confirm, set forecast, urgency with reasons, set criticality and escalation contact, approve/reject proposals |
| `jira:projectPage` | "Covenant cross-team commitments": the operator board for one project: visual dependency map, filters, commitments table with Confirm and Re-check, **New commitment** form, team pairs, teams and chains; demo-data load and clear |
| `jira:globalPage` | "Covenant team dependencies": the same operator board across all projects, with a project filter |
| UI Kit `Frame` | The visual dependency map: an SVG graph (`resources/depgraph`) inside both pages, wired to the filters through the Events API |
| `trigger` | Re-evaluates risk on Jira issue, comment and issue-link events |
| `scheduledTrigger` | Daily re-evaluation and escalations (deadlines approaching or passing, forecasts going stale) |
| Forge custom entities (KVS) | Commitments, decisions, proposals and approvals |
| Teamwork Graph API (`requestTeamworkGraph`) | Two persisted Cypher queries per deliverable: owning team, linked code activity |

Jira REST APIs used: issues, comments, issue links, JQL search, `mypermissions`.
Scopes: `read:jira-work`, `write:jira-work`, `read:jira-user`, `storage:app`, plus read-only Teamwork
Graph scopes `read:graph:issue:jira`, `read:graph:team:atlassian`, `read:graph:branch:external`,
`read:graph:commit:external`, `read:graph:build:external`.

**Bonus: Best Agents.** The app ships a `rovo:agent` module (the bonus requirement) with six
`action` modules that it calls as tools.

**Bonus: Teamwork Graph integration.** Covenant consumes the Teamwork Graph API
([src/adapters/teamworkGraph.js](Covenant/src/adapters/teamworkGraph.js)):

| Query ([Covenant/twg/](Covenant/twg/)) | Cypher relationship | Used for |
|---|---|---|
| `owning-teams.cypher` | `atlassian_team_assigned_jira_work_item` | Names the team that owns the deliverable: who the agent says to talk to |
| `delivery-activity.cypher` | `jira_work_item_links_external_branch` / `_commit` / `_build` | Counts linked code work; "no code linked" is surfaced as extra risk evidence |

The results appear in the issue panel and in the `investigate-risk` action the agent calls. Queries run
**as the user** (Teamwork Graph does not allow app calls), so results are permission-filtered for that
person. For the same reason the graph is never an input to the risk model, which also runs in
background triggers: it is evidence shown beside the risk. If the query keys are not set, Covenant
reports "not configured" and keeps working.

Not entered: MCP and Marketplace bonuses.

## Try it (judges)

1. **Install:** `<INSTALLATION_LINK>` and install it into a Jira Cloud site with Rovo enabled.
   Approve the Teamwork Graph scopes when asked.
2. Open any Jira software project you administer and choose **Covenant cross-team commitments** in the
   project sidebar.
3. Click **Load demo data** (it loads in a few steps, about a minute). This creates the **Checkout v2**
   pilot for a customer, Acme Retail, two weeks out: 20 linked Jira tasks owned by Security, Platform,
   Payments, Data, Mobile, Web, SRE, QA, Compliance, Marketing, Support, Customer Success and Program
   management, plus five outside parties: a payment vendor (PayGate), a partner bank (Northwind Bank),
   a pen-test firm (Redline Security), the app store review and the customer. It also creates
   16 commitments between them, with comments on the issues explaining each slip:
   - **Security → Platform** (high): KMS signing keys were promised yesterday: **breached**.
   - **PayGate → Payments** (high): the vendor's sandbox access is two days late.
   - **Platform → Payments** (critical): the auth token service is **at risk** because of the key service.
   - **Payments → Mobile** (two promises) and **Payments → Web**: at risk, because they wait on Platform.
   - **Redline Security → Compliance** and **Mobile → Marketing**: proposals, waiting to be confirmed.
   - **Compliance → Customer Success** and **Customer Success → Acme Retail** (critical): the end of the chain.

   Two confirmed decisions are added too (security review before customer release; mocks internal only).
   Covenant posts reminder and escalation comments that @mention you as the owner and the project lead.
   **Clear demo data** removes all of it so the demo can be loaded again.
4. **Needs attention** lists the high and critical commitments, with plain-language reasons ("depends on an
   at-risk commitment from Platform"). They are also highlighted in every table and on the issue panel.
5. On the **Map** tab, teams run left to right from Security to Acme Retail. Each promise is its own arrow,
   coloured by status: dashed = not confirmed yet, thick and glowing = high or critical urgency, and a
   red or orange **!** on a team = it owes urgent promises. Click a team to filter every tab to it; click an
   arrow to list its commitments. Try the quick filters, confirm a proposal from the **Commitments** tab,
   or click **New commitment**: pick a deliverable from the suggestions (or type any key), and Covenant
   reads the deadlines of every task waiting on it, suggests a committed date that keeps them on time,
   shows which tasks a later date would make late, and, if you do not confirm it yourself, @mentions the
   person you choose from the space to confirm it. **Apps → Covenant team dependencies** shows the same
   board across all projects.
6. Open Rovo chat, pick **Covenant Commitments Agent** and ask:
   - "Investigate the risk on the Payment API task" (use its issue key)
   - "What does Platform owe, and what is at risk?"
   - "Find a recovery plan that respects our decisions"
   - "Which promises does the Acme Retail pilot depend on, and which are at risk?"

   Expected result: releasing to customers before security review → **CONFLICT** (blocked by the
   security decision). Decoupling Mobile with internal-only mock endpoints → **ALLOWED** and lowers the
   downstream delay → submitted as a proposal.
7. Back in the panel, **Approve** the proposal and copy the execution id. Ask the agent to "execute
   approved recovery <id>". Covenant creates a linked `Covenant recovery:` task and a comment, then
   re-evaluates the commitment.
8. **Teamwork Graph:** in the panel, the commitment shows a *Teamwork Graph* block with the owning team
   and linked code activity. To see real values, assign the Payment API issue to an Atlassian team and
   link a branch or commit from a connected repository (mention the issue key in a branch name or
   commit message). With no code linked, the panel shows *No linked code activity yet* and the agent
   cites it as risk evidence.

Demo video: `<YOUTUBE_DEMO_LINK>`

## Submission placeholders

Replace these before submitting:

| Placeholder | Where | What to put |
|---|---|---|
| `<INSTALLATION_LINK>` | README, "Try it" | Link from the Developer Console → your app → Distribution → Share |
| `<YOUTUBE_DEMO_LINK>` | README, "Try it" | Public YouTube video, under 5 minutes |
| `<TWG_TEAMS_QUERY_KEY>` | `Covenant/.env` | `queryKey` returned when registering `twg/owning-teams.cypher` |
| `<TWG_ACTIVITY_QUERY_KEY>` | `Covenant/.env` | `queryKey` returned when registering `twg/delivery-activity.cypher` |
| `<YOUR_SITE>` | README, "Develop" | Your Jira Cloud site name, e.g. `my-team` for my-team.atlassian.net |

## Develop

```bash
cd Covenant
npm install
npm run build          # bundles the dependency-map frame into resources/depgraph/build (npm run deploy does this too)
npm test               # rules engine, dependency, risk and Teamwork Graph adapter tests (vitest)
forge lint
forge deploy --non-interactive -e development --approve MAJOR_VERSION_RULE   # scopes changed → major version
forge install --non-interactive --site <YOUR_SITE>.atlassian.net --product jira -e development
# already installed? add --upgrade to the install command so the site grants the new scopes
```

### Set up Teamwork Graph (once per app)

Teamwork Graph only runs queries registered against your app ahead of time.

1. Open [TWG Labs query builder](https://teamwork-graph.atlassian.com/query-builder), select your site,
   and register each file in [Covenant/twg/](Covenant/twg/) against the Covenant app (you must be an
   app contributor). Declare one parameter: `id`, type `ARI`, required.
2. Copy `Covenant/.env.example` to `Covenant/.env` (already done in this repo; `.env` is git-ignored)
   and paste the two returned `queryKey` values.
3. Push them to Forge and redeploy. Forge does not read `.env` itself; the script runs
   `forge variables set` for each value:

   ```bash
   npm run env:push              # development; or: node scripts/forge-env.mjs push production
   npm run deploy
   ```

   For local development, `npm run tunnel` starts `forge tunnel` with the same values exported as
   `FORGE_USER_VAR_*`.

Wait about a minute after registering before the queries can be called.

Code layout (`Covenant/src`):

- `engine/`: logic with no Forge calls: decision rules (`rules.js`), dependency propagation
  (`dependencies.js`), risk (`risk.js`), what-if simulation (`simulate.js`), urgency and
  escalation policy (`urgency.js`)
- `actions/`: Rovo action handlers
- `resolvers/`, `frontend/`: issue panel, project page and global page (UI Kit). Both pages render the
  shared operator board (`frontend/board/`, backend `resolvers/board.js`); the map layout is pure
  (`engine/graphLayout.js`) and is drawn by `../resources/depgraph` inside a UI Kit `Frame`
- `execution/`: approval binding and resumable, step-by-step execution
- `triggers/`: event, daily and notification jobs
- `adapters/`: Jira REST, Teamwork Graph, permissions and storage
- `seed/`: demo scenario
- `../twg/`: Cypher queries to register with Teamwork Graph
- `../scripts/forge-env.mjs`: pushes `.env` to Forge variables, or starts a tunnel with them

## Limitations

- Forecasts come from the owner's forecast (if updated within the last 7 days), otherwise the Jira due
  date. Remaining work comes from the time-tracking estimate.
- Only Jira "Blocks" links are followed, up to 3 hops.
- Teams are matched by name. Jira's Team field is read when present, but its exact format is not
  formally documented, so typing the team on the commitment is the reliable option. The team map
  reads at most 500 commitments.
- Recovery execution creates a follow-up task. It does not edit due dates or scope directly.
- Escalations run on Jira events and in the daily job, so a time-based one (for example 24 hours at
  risk) can fire up to a day late. Thresholds are Forge variables: `ESCALATION_REMINDER_DAYS`
  (default 5) and `ESCALATION_AT_RISK_HOURS` (default 24; set it to 0 to demo the escalation).
- Teamwork Graph context is shown only when someone views the panel or asks the agent. Background
  jobs run as the app, and Teamwork Graph only accepts calls made as a user. Activity counts stop at
  25 results per query (shown as `25+`).
