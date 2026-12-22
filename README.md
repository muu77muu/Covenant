# Covenant: cross-team commitment tracking for Jira, with a Rovo agent

**Covenant is an Atlassian Forge app for Jira.** It keeps track of the promises one team makes to
another ("the backend team will deliver the usage tables to the frontend team by the 12th") and the
decisions that limit how work may be done ("billing changes reach customers only after security review").
It follows Jira dependency links to warn when a commitment is at risk, reads **Atlassian's Teamwork
Graph** to see which team owns the work and whether any code is actually moving on it, and writes each
promise back into the graph so Rovo Search and Chat can find it. A **Rovo agent** then looks for
a recovery plan that does not break any confirmed decision, and a person approves it before anything
changes in Jira.

> **Category:** Apps for Software Teams · **Bonus prizes:** Best Agents (Rovo), Best app with Teamwork Graph integration

## The problem

On teams that depend on each other, a lot of delivery risk is never written down:

- **Commitments stay in comments.** "We'll have the API ready for Mobile by Friday" gets typed into a
  Jira comment and is forgotten. When the API slips, nobody connects the slip to the promise or to the
  Mobile work that is now blocked.
- **Decisions get lost.** The team agreed that billing changes need a security review. Three weeks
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
| **Investigate** | Ask the agent "why is this at risk?". It explains the forecast, the slip, the downstream issues that become late and the decisions that apply. Teamwork Graph adds the owning team and the branches, commits and builds linked to the deliverable, so "due in 2 days, no code linked yet" raises the promise's urgency. |
| **Search** | Every promise is published to Teamwork Graph, linked to its Jira issues and visible to the people involved, so Rovo Search and Rovo Chat answer "what has the backend team promised, and is it on track?". |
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
| `action` × 16 | Rovo actions the agent calls, one for each step of a promise's life (see below) |
| `graph:connector` | Writes every promise into Teamwork Graph as a document linked to its Jira issues, so Rovo Search and Chat can find it |
| `jira:issuePanel` | "Covenant commitments & decisions" panel: confirm, set forecast, urgency with reasons, set criticality and escalation contact, approve/reject proposals |
| `jira:projectPage` | "Covenant cross-team commitments": the operator board for one project: visual dependency map, filters, commitments table with Confirm and Re-check, **New commitment** form, team pairs, teams and chains; demo-data load and clear |
| `jira:globalPage` | "Covenant team dependencies": the same operator board across all projects, with a project filter |
| UI Kit `Frame` | The visual dependency map: an SVG graph (`resources/depgraph`) inside both pages, wired to the filters through the Events API |
| `trigger` | Re-evaluates risk on Jira issue, comment and issue-link events |
| `scheduledTrigger` | Daily re-evaluation and escalations (deadlines approaching or passing, forecasts going stale) |
| Forge custom entities (KVS) | Commitments, decisions, proposals and approvals |
| Teamwork Graph API (`requestTeamworkGraph`) | Two persisted Cypher queries per deliverable: owning team, linked code activity |
| Teamwork Graph connector SDK (`@forge/teamwork-graph`) | `setObjects`, `mapUsers`, `deleteObjectsByExternalId`: promises in, kept in sync, removed when deleted |

Jira REST APIs used: issues, comments, issue links, JQL search, `mypermissions`.
Scopes: `read:jira-work`, `write:jira-work`, `read:jira-user`, `storage:app`, plus read-only Teamwork
Graph scopes `read:graph:issue:jira`, `read:graph:team:atlassian`, `read:graph:branch:external`,
`read:graph:commit:external`, `read:graph:build:external`, and the connector scopes
`read:object:jira`, `write:object:jira`, `delete:object:jira`.

**Bonus: Best Agents.** The app ships a `rovo:agent` module (the bonus requirement) with 16
`action` modules that it calls as tools, covering every moment of a promise's life. Actions that
change something are declared `CREATE` or `UPDATE`, so Rovo asks the person to confirm before they
run, and each one checks the same permissions as the board and the panel.

| Moment | Action | What the agent does |
|---|---|---|
| Triage | `get-attention` | What needs me now: changes waiting for my answer, promises waiting for my confirmation, my promises in trouble or gone quiet, promises made to me that are slipping, loops with the cheapest way out, overloaded teams |
| Discover | `suggest-commitments` | Jira Blocks links between teams that nobody has promised yet, with a suggested statement, date and owner |
| Agree | `capture-agreement`, `confirm-commitment` | Turns a comment into a proposed promise or decision; the owner or a project admin confirms it |
| Track | `investigate-risk`, `check-delivery-evidence`, `set-confidence` | Why it is at risk; Teamwork Graph evidence (is code moving, who owns it); the owner's own confidence |
| Plan | `simulate-slip`, `get-team-dependencies` | What moves if it slips N days (other teams' promises, Jira releases); who owes what to whom |
| Renegotiate | `propose-change`, `preview-change`, `respond-to-change` | Ask for a new date or wording with a reason; see the knock-on changes; the other side accepts or rejects, optionally moving everything downstream in one go |
| Recover | `evaluate-recovery-option`, `submit-recovery-proposal`, `execute-approved-recovery` | Options checked against confirmed decisions; a person approves; Covenant carries it out |
| Follow up | `nudge-owner` | @mentions the owner on the issue to ask for an update (once a day per promise) |

**Bonus: Teamwork Graph integration.** Covenant both **reads from** and **writes to** Teamwork Graph.

*Reads* ([src/adapters/teamworkGraph.js](Covenant/src/adapters/teamworkGraph.js)), with two persisted Cypher queries:

| Query ([Covenant/twg/](Covenant/twg/)) | Cypher relationship | Used for |
|---|---|---|
| `owning-teams.cypher` | `atlassian_team_assigned_jira_work_item` | The team that owns the deliverable: who to talk to, and the promising team on the map when nobody named one |
| `delivery-activity.cypher` | `jira_work_item_links_external_branch` / `_commit` / `_build` | Linked code work: a promise due within a week with nothing linked is flagged |

Queries run **as the user** (Teamwork Graph does not allow app calls), so results are permission-filtered
for that person. Each time a person's request reads the graph (the issue panel, the board's **Check
delivery evidence**, the agent), the result is saved on the promise
([engine/graphEvidence.js](Covenant/src/engine/graphEvidence.js)). The risk engine, the daily job and
the map then use it without a user: *"due in 3 days and no branch, commit or build is linked"* and
*"Teamwork Graph says Platform owns the work"* become signals that raise urgency. They never mark a
promise at risk on their own, because "nothing linked" may only mean this user cannot see the code.

*Writes* ([src/adapters/graphConnector.js](Covenant/src/adapters/graphConnector.js), `graph:connector`
module): every promise becomes an `atlassian:document` object whose text says who promised what to
whom, by when, how it is going and why. It is associated with its deliverable and waiting Jira issues,
labelled by status and team, and visible only to the people involved (owner, who recorded it, who
confirmed it, who proposed a change). Each save sends it again only if something searchable changed,
and deleting a promise removes it. So Rovo Search and Rovo Chat can answer *"what has the backend
developer promised the tech lead?"* or *"which v3.0 promises are at risk?"* from Covenant's data,
next to the Jira work items it is about.

If the query keys are not set or the connector is not connected, Covenant says so and keeps working.

Not entered: MCP and Marketplace bonuses.

## Try it (judges)

1. **Install:** `<INSTALLATION_LINK>` and install it into a Jira Cloud site with Rovo enabled.
   Approve the Teamwork Graph scopes when asked. To publish promises into Teamwork Graph, a site admin
   opens **Atlassian Administration → Apps → Connected apps → Covenant → Connections** and clicks
   **Connect** (every existing promise is sent at once; new ones follow as they are saved).
2. Open any Jira software project you administer and choose **Covenant cross-team commitments** in the
   project sidebar.
3. Click **Load demo data** (it loads in a few steps, about a minute). This creates **Orbit v3.0**: a small
   SaaS team shipping usage-based billing two weeks out while the same people keep v2.x running. Eight
   roles, each with varied work: product manager, designer, tech lead, backend developer, frontend
   developer, QA engineer, DevOps engineer and support engineer; outside the team, the hosting provider
   (CloudHost), an enterprise customer (Northwind Corp) and the customers waiting for the launch. It creates
   20 linked Jira tasks (tagged `[v2.x]` for maintenance and `[v3.0]` for the feature) and 17 commitments,
   with comments on the issues explaining each slip:
   - **Backend developer → QA engineer** (high): the v2.x invoice rounding fix for Northwind was promised
     yesterday: **breached**. Hotfix 2.14.1 and **Support engineer → Northwind Corp** (critical, SLA) are
     **at risk** behind it.
   - **Circular dependency, Backend developer ⇄ Tech lead:** the tech lead cannot sign off the v3.0
     architecture without the backend developer's prototype, and the backend developer cannot build the
     schema without that sign-off and the tech lead's Postgres upgrade (which slipped when CloudHost moved
     its maintenance window).
   - **DevOps engineer → Customers (v3.0 launch)** (critical): the announced launch is at risk.
   - **Designer → Support engineer** and **Support engineer → Customers**: proposals, not yet confirmed.

   **Two people:** if the project has a second active user, they play the QA engineer, frontend developer
   and support engineer (their tasks are assigned to them), and you play the other roles. Each promise is
   owned by whoever plays the promising role and recorded by whoever waits for it, so log in as each
   person to see their own promises, the **Promised to me** filter, a change waiting for *their* answer
   (the designer's and QA's proposed dates), a proposal for *them* to confirm, and escalations that
   reach the other person. With nobody else in the project, you play every role.

   Two confirmed decisions are added too (billing changes reach customers only after security review;
   mock billing endpoints for internal integration only). Covenant posts reminder and escalation comments
   that @mention you as the owner and the project lead. **Clear demo data** removes all of it so the demo
   can be loaded again.
4. **Needs attention** lists the high and critical commitments, with plain-language reasons ("depends on an
   at-risk commitment from Backend developer"). **Show on map** opens the arrow behind each one. They are also
   highlighted in every table and on the issue panel.
5. On the **Map** tab, the **Team map** runs left to right from the providers to the people waiting; the
   **Task map** shows the Jira tasks and their Blocks links. **Legend** (top right of the map) explains the
   colours: red dotted and flashing = at risk, solid red = breached, bold = high or critical, a red or
   orange **!** = owes urgent promises, and the box edges show what it waits on (left) and owes (right).
   Promises that go round in a circle (A → B → C → A) are drawn inside a shaded **Circular** frame, members
   stacked top to bottom, each marked ⟲; loops are also listed under **Needs attention** and in the
   **In a loop** quick filter, because no team in a loop can finish first.
   Click a box, an arrow or a loop frame to highlight it and list its promises in the table under the map. Try the quick
   filters, confirm a proposal from the **Commitments** tab, or click **New commitment**: pick a
   deliverable from the suggestions (or type any key), and Covenant reads the deadlines of every task
   waiting on it, suggests a committed date that keeps them on time, shows which tasks a later date would
   make late. Every new commitment starts as **Awaiting confirmation**; if someone else owns it, Covenant
   @mentions them to confirm it, and if you own it (or are a project admin) click **Confirm now**.
   **Apps → Covenant team dependencies** shows the same board across all projects.
   Beyond tracking, the board helps act on what it finds:
   - **Details** on any commitment: **What if it slips** (pick 1–14 days and see which other promises and
     Jira releases would move, and by how much), **Change** (propose a new date or scope with a reason;
     the other side, or a project admin, accepts or rejects it, and the date only moves once accepted),
     **Confidence** (the owner says high, medium or low; low marks it at risk before any date slips) and
     **History** (recorded, confirmed, status changes, changes proposed and accepted).
     **Accepting a new date opens Review changes:** every promise waiting on it that would no longer fit,
     with its new date (each waiting team still needs its own remaining work after the one before
     lands), the Jira due dates that should follow, releases that would ship late, and who will be
     told. Untick anything to leave it, then **Confirm N changes** once. Promises you may change are
     moved at once (you are the side waiting for them, or a project admin); the others are proposed to
     their other side. Everyone involved gets **one** summary comment, not one per promise, and the
     re-scoring that follows stays quiet. Try it on QA's proposed hotfix date: the hotfix deployment
     and the Northwind promise move with it.
     In the demo, the tech lead has proposed moving the Postgres upgrade after CloudHost's new window:
     it is listed under **Needs attention** with **Review**. QA has set its confidence in the v3.0 sign-off
     to low, and the prototype's date already moved once.
   - **Needs attention** also lists changes waiting for your answer, **overloaded** teams (several promises
     due within 14 days and some already slipping), and for each loop the cheapest way out (which promise
     to re-plan), with **I am handling it** so others can see someone owns it.
   - **Suggestions** lists Jira Blocks links between different teams, people or projects that no promise
     covers yet (four in the demo). **Record promise…** opens New commitment already filled in.
   - Quick filters **My promises** and **Change waiting**.
   - Covenant also reads progress from Jira: an issue moved to Done counts as delivered even without a
     resolution, more estimated work than days left marks the promise at risk, and an issue nobody has
     touched for a week adds urgency and prompts the owner with a check-in comment.
6. Open Rovo chat, pick **Covenant Commitments Agent** and ask:
   - "Investigate the risk on the metering schema task" (use its issue key)
   - "What does the Backend developer owe, and what is at risk?"
   - "Find a recovery plan for the v3.0 release that respects our decisions"
   - "Which promises does the v3.0 release depend on, and which are at risk?"
   - "The usage tables need two more days: propose moving that promise to <date>" (the agent records a
     proposed change; the other side accepts it in the panel, or asks the agent to "accept that change")
   - "What needs my attention today?" (changes to answer, promises to confirm, loops, overloaded teams)
   - "What happens if the metering schema slips 5 days?" (other teams' promises and releases that move)
   - "Which promises due soon have no code activity yet?" (Teamwork Graph evidence)
   - "Which dependencies between teams has nobody promised yet?" (four in the demo)
   - "Ask the owner of the Northwind rounding fix for an update" (posts an @mention comment)

   Expected result: releasing billing to customers before the security review → **CONFLICT** (blocked
   by the security decision). Decoupling the frontend dashboard from the unfinished usage tables with internal-only mock billing
   endpoints → **ALLOWED** and lowers the downstream delay → submitted as a proposal.
7. Back in the panel, **Approve** the proposal and copy the execution id. Ask the agent to "execute
   approved recovery <id>". Covenant creates a linked `Covenant recovery:` task and a comment, then
   re-evaluates the commitment.
8. **Teamwork Graph, reading:** in the panel, the commitment shows a *Teamwork Graph* block with the
   owning team and linked code activity. On the board, **Check delivery evidence** reads the graph for
   every promise due in the next two weeks; the demo tasks have no code linked, so the ones due within a
   week are flagged *"no branch, commit or build is linked"* and move up in urgency. To see real values,
   assign a demo task (for example the usage tables) to an Atlassian team and link a branch or commit
   from a connected repository (mention the issue key in a branch name or commit message), then check again.
9. **Teamwork Graph, writing:** once the connector is connected (step 1), search for *"usage tables"* or
   *"promise"* in **Rovo Search**, or ask **Rovo Chat** "what has the backend developer promised?":
   Covenant's promises come back as documents linked to their Jira issues. A project admin can press
   **Sync to Teamwork Graph** on the board to resend them.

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
npm test               # rules engine, dependency, risk and Teamwork Graph tests (vitest)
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
3. Optional: set `TWG_SHARE_WITH_WORKSPACE=true` in `.env` to let everyone on the site find promises
   in Rovo Search (by default only the people involved in each promise can).
4. Push them to Forge and redeploy. Forge does not read `.env` itself; the script runs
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
- `actions/`: Rovo action handlers (`agent.js`: attention, confirm, evidence, confidence, what-if,
  renegotiation and nudges; `evidence.js`: Teamwork Graph evidence; `suggestions.js`)
- `resolvers/`, `frontend/`: issue panel, project page and global page (UI Kit). Both pages render the
  shared operator board (`frontend/board/`, backend `resolvers/board.js`); the map layout is pure
  (`engine/graphLayout.js`) and is drawn by `../resources/depgraph` inside a UI Kit `Frame`
- `execution/`: approval binding and resumable, step-by-step execution
- `triggers/`: event, daily and notification jobs
- `adapters/`: Jira REST, Teamwork Graph (reading: `teamworkGraph.js`; writing: `graphConnector.js`),
  permissions and storage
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
- Teamwork Graph is only read when someone views the panel, presses **Check delivery evidence** or asks
  the agent (Teamwork Graph only accepts calls made as a user). Background jobs reuse the last saved
  evidence for up to 3 days. Activity counts stop at 25 results per query (shown as `25+`).
- Published promises are visible to the people involved in them, not to everyone who can see the
  Jira issues; `TWG_SHARE_WITH_WORKSPACE=true` widens that to the whole site.
