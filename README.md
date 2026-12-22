# Covenant: cross-team commitment tracking for Jira

**Covenant is an Atlassian Forge app for Jira.** It keeps track of the promises one team makes to
another ("the backend team will deliver the usage tables to the frontend team by the 12th") and the
decisions that limit how work may be done ("billing changes reach customers only after security review").
It follows Jira dependency links to warn when a commitment is at risk, reads **Atlassian's Teamwork
Graph** to see which team owns the work and whether any code is actually moving on it, and writes each
promise back into the graph next to the Jira issues it is about. When a promise is in trouble, Covenant
checks each recovery plan against the team's confirmed decisions and the dependency graph, and a person
approves it before anything changes in Jira.

> **Category:** Apps for Software Teams · **Bonus prize:** Best app with Teamwork Graph integration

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
| **Capture** | **New commitment** on the board, or one click on a **suggestion**: every Jira Blocks link between two teams that no promise covers yet, filled in from Jira and Teamwork Graph (teams, owner, date). Each starts as a *proposal*. |
| **Confirm** | The owner or a project admin confirms each proposal. Covenant ignores unconfirmed records, so nobody can create an obligation for someone else. |
| **Monitor** | Covenant follows "Blocks" links up to 3 hops to see how a late issue delays the work that depends on it. It re-checks risk on every issue or link change and once a day, and posts a Jira comment when a commitment becomes at risk. |
| **Prioritize and escalate** | Each commitment gets an **urgency score** (0–100: critical, high, medium or low) from its criticality, days left, slip, downstream impact and risk state, with the reasons spelled out. The project page sorts by it. Escalations are Jira comments that @mention the person, so Jira notifies them: the owner 5 days before the date, the escalation contact (the project lead unless set) when a commitment is still at risk after 24 hours with no approved fix, and when a high or critical commitment is breached. Each fires once. |
| **Map team dependencies** | Every commitment links a **providing team** and a **waiting team**: set on the commitment, or read from Jira's Team field. The **Covenant team dependencies** page (top-bar **Apps** menu) shows, across all projects, who owes whom with counts on track, at risk and breached, each team's totals, and **commitment chains**: when one team's deliverable blocks another's, the second promise depends on the first. An at-risk upstream promise raises the urgency of the ones that depend on it. |
| **Investigate** | The issue panel says why a promise is at risk: the forecast, the slip, the downstream issues that become late and the decisions that apply. Teamwork Graph adds the owning team and the branches, commits and builds linked to the deliverable, so "due in 2 days, no code linked yet" raises the promise's urgency. |
| **Publish** | Every promise is published to Teamwork Graph as a document linked to its Jira issues and visible only to the people involved, so tools that read the graph see who promised what. |
| **Recover** | On an at-risk promise, **Plan a recovery…** in the issue panel: move the date, start the waiting work early with mocks, reduce scope, ask for an approval or release now. A rules engine checks the plan against the confirmed decisions, and a simulation checks whether it actually reduces lateness. Only plans that pass both checks can be proposed. |
| **Track record** | When a promise is delivered, or its date passes undelivered, Covenant notes how it turned out. The **Track record** tab shows, per promising team, how many promises were **kept** (on the first date, or on a date both sides agreed to move it to in time), how many were late or missed, by how many days, and how often dates moved, with a month-by-month trend. Archiving or deleting a promise does not change it. |
| **Ask for a promise when a link appears** | When someone adds a Jira Blocks link between two teams' tasks and no promise covers it, Covenant comments once on the blocking task, @mentioning its assignee (and the waiting task's), and the issue panel there has the promise filled in. |
| **Weekly digest** | Once a week, each person gets one Jira email: what waits for their answer, what they owe and what is owed to them that is slipping or due within two weeks. Project admins can send it now or turn it off. |
| **Approve and carry out** | A person with edit rights approves the proposal, then clicks **Carry it out**. It creates a linked follow-up task and a comment, and records the change on the commitment. It never moves the committed date: that needs the recipient team's agreement. |

### Safeguards

- **Approval is bound to the state at approval time.** Each approval is single-use, expires after 24
  hours, and is cancelled if the issues or decisions change before it runs.
- **People see only what Jira lets them see.** Reads are checked as the user, and records from
  restricted issues or comments are hidden from users who cannot view the source.
- **Retries do not duplicate work.** If execution fails partway, retrying it resumes from the step that
  failed instead of creating duplicate tasks.

## How it uses Atlassian context (the Codegeist theme)

The challenge asks for apps that know *who's doing what, what's already been decided, and what needs to
happen next*. Covenant maps onto that directly:

| Codegeist theme | In Covenant |
|---|---|
| Who's doing what | Commitments with an owner, a recipient team, a deliverable issue and a date; the owning Atlassian team from Teamwork Graph |
| Is the work actually moving | Branches, commits and builds linked to the deliverable, read from Teamwork Graph (GitHub, Bitbucket, GitLab and other connected tools) |
| What's already been decided | Confirmed decisions, stored as rules the engine can check |
| What needs to happen next | Risk with reasons, affected downstream work, and recovery plans that pass the team's rules |
| Turning data into a decision that moves work | Plan checked against decisions → person approves → Jira task, link and comment are created |

## How it meets the technology requirement

Covenant is built only on **Forge** (UI Kit, Node.js 22 runtime, Forge storage) and integrates with
**Jira** and **Teamwork Graph**:

| Forge module | Purpose |
|---|---|
| `graph:connector` | Writes every promise into Teamwork Graph as a document linked to its Jira issues, kept in sync |
| `jira:issuePanel` | "Covenant commitments & decisions" panel: confirm, set forecast, urgency with reasons, set criticality and escalation contact, plan, approve and carry out recoveries; suggested promises for uncovered Blocks links |
| `jira:projectPage` | "Covenant cross-team commitments": the operator board for one project: visual dependency map, filters, commitments table with Confirm and Re-check, **New commitment** form, team pairs, teams and chains; demo-data load and clear |
| `jira:globalPage` | "Covenant team dependencies": the same operator board across all projects, with a project filter |
| UI Kit `Frame` | The visual dependency map: an SVG graph (`resources/depgraph`) inside both pages, wired to the filters through the Events API |
| `trigger` | Re-evaluates risk on Jira issue, comment and issue-link events; asks for a promise when a new Blocks link between teams has none |
| `scheduledTrigger` | Daily re-evaluation and escalations (deadlines approaching or passing, forecasts going stale); weekly digest |
| Forge custom entities (KVS) | Commitments, decisions, proposals and approvals; plain keys for the track record, team leads and settings |
| Teamwork Graph API (`requestTeamworkGraph`) | Two persisted Cypher queries per deliverable: owning team, linked code activity |
| Teamwork Graph connector SDK (`@forge/teamwork-graph`) | `setObjects`, `mapUsers`, `deleteObjectsByExternalId`: promises in, kept in sync, removed when deleted |

Jira REST APIs used: issues, comments, issue links, JQL search, `mypermissions`, issue notifications (`/issue/{key}/notify`, for the digest).
Scopes: `read:jira-work`, `write:jira-work`, `read:jira-user`, `storage:app`, plus read-only Teamwork
Graph scopes `read:graph:issue:jira`, `read:graph:team:atlassian`, `read:graph:branch:external`,
`read:graph:commit:external`, `read:graph:build:external`, and the connector scopes
`read:object:jira`, `write:object:jira`, `delete:object:jira`.

**Bonus: Teamwork Graph integration.** Covenant both **reads from** and **writes to** Teamwork Graph.

*Reads* ([src/adapters/teamworkGraph.js](Covenant/src/adapters/teamworkGraph.js)), with two persisted Cypher queries:

| Query ([Covenant/twg/](Covenant/twg/)) | Cypher relationship | Used for |
|---|---|---|
| `owning-teams.cypher` | `atlassian_team_assigned_jira_work_item` | The team that owns the deliverable: who to talk to, and the promising team on the map when nobody named one |
| `delivery-activity.cypher` | `jira_work_item_links_external_branch` / `_commit` / `_build` | Linked code work: a promise due within a week with nothing linked is flagged |

Queries run **as the user** (Teamwork Graph does not allow app calls), so results are permission-filtered
for that person. Each time a person's request reads the graph (the issue panel, the board's **Check
delivery evidence**), the result is saved on the promise
([engine/graphEvidence.js](Covenant/src/engine/graphEvidence.js)). The risk engine, the daily job and
the map then use it without a user: *"due in 3 days and no branch, commit or build is linked"* and
*"Teamwork Graph says Platform owns the work"* become signals that raise urgency. They never mark a
promise at risk on their own, because "nothing linked" may only mean this user cannot see the code.

*Writes* ([src/adapters/graphConnector.js](Covenant/src/adapters/graphConnector.js), `graph:connector`
module): every promise becomes an `atlassian:document` object whose text says who promised what to
whom, by when, how it is going and why. It is associated with its deliverable and waiting Jira issues,
labelled by status and team, and visible only to the people involved (owner, who recorded it, who
confirmed it, who proposed a change). Each save sends it again only if something searchable changed,
and deleting a promise removes it. The promise then sits in the graph next to the Jira work items it
is about, for any Atlassian tool that reads the graph.

If the query keys are not set or the connector is not connected, Covenant says so and keeps working.

Not entered: Rovo agent, MCP and Marketplace bonuses.

## Try it (judges)

1. **Install:** `<INSTALLATION_LINK>` and install it into a Jira Cloud site.
   Approve the Teamwork Graph scopes when asked. To publish promises into Teamwork Graph, a site admin
   opens **Atlassian Administration → Apps → Connected apps → Covenant → Connections** and clicks
   **Connect** (every existing promise is sent at once; new ones follow as they are saved).
2. Open any Jira software project you administer and choose **Covenant cross-team commitments** in the
   project sidebar.
3. Choose **More → Load demo data** (it loads in five short steps, about a minute). This creates **Orbit v3.0**: a small
   SaaS team shipping usage-based billing two weeks out while the same people keep v2.x running. Six
   roles, each with varied work: product manager, backend developer, frontend developer, QA engineer,
   DevOps engineer and support engineer; outside the team, the hosting provider (CloudHost), an
   enterprise customer (Northwind Corp) and the customers waiting for the launch. It creates 20 linked
   Jira tasks (tagged `[v2.x]` for maintenance and `[v3.0]` for the feature) and 18 promises, already
   recorded, with comments on the issues explaining each slip. When it finishes, the board opens on
   the team map, built so it shows every entry of its legend:
   - **Critical:** **Backend developer → QA engineer** (high), the v2.x invoice rounding fix for
     Northwind, was promised yesterday: **breached**. **DevOps engineer → Support engineer** (critical),
     the hotfix 2.14.1 deploy that Northwind's escalation waits for, is at risk with critical urgency.
   - **At risk (orange):** QA's hotfix and v3.0 sign-offs (two on one arrow, so it carries an orange
     **2**), the usage tables, and CloudHost's maintenance window, which moved.
   - **On track:** the spec and the plan migration rules (**Product manager → Backend developer**, a
     plain **2**), the dashboard, the v3.0 release to customers and Northwind's confirmation.
   - **Delivered:** the frontend developer's Safari PDF fix (loading moves it to Done in Jira; if your
     workflow has no transition straight to Done, it stays on track).
   - **Awaiting confirmation:** the product manager's service credit and support's help articles.
   - **Circular dependency, Product manager ⇄ Backend developer:** the product manager cannot set the
     price tiers without the backend developer's prototype and cost estimate (late, and already moved
     once), and the backend developer cannot build the usage tables without the signed-off spec.
   - **Task map:** every Blocks link joins two different roles, and all but **two** carry a promise: the payment SDK update → hotfix regression test (magenta dashed),
     and the rating engine → v3.0 billing tests (thicker: the late usage tables make the tests finish
     late). Filter the board to the *Backend developer* team and QA's hotfix sign-off link turns to grey
     dots: promised, but filtered out.

   **Two people:** if the project has a second active user, they play the QA engineer, frontend developer
   and support engineer (their tasks are assigned to them), and you play the product manager, backend
   developer and DevOps engineer. Each promise is owned by whoever plays the promising role and recorded
   by whoever waits for it, so log in as each person to see their own promises (**Show → Promised to
   me**), a change waiting for *their* answer (QA's proposed v3.0 sign-off date for you, the backend
   developer's usage tables date for them), a proposal for *them* to confirm, and escalations that
   reach the other person. With nobody else in the project, you play every role.

   Two confirmed decisions are added too (billing changes reach customers only after security review;
   mock billing endpoints for internal integration only). Covenant posts reminder and escalation comments
   that @mention you as the owner and the project lead. **More → Clear demo data** (it asks first) removes all of it so the demo
   can be loaded again.
4. The **attention list** at the top of the board (each group marked with an exclamation mark) lists the high and critical commitments, with plain-language reasons ("depends on an
   at-risk commitment from Backend developer"). **Show on map** opens the arrow behind each one. They are also
   highlighted in every table and on the issue panel.
5. On the **Map** tab, the **Team map** runs left to right from the providers to the people waiting; the
   **Task map** shows the Jira tasks and their Blocks links. **Legend** (top right of the map) explains the
   colours, which follow one rule everywhere (map, tables, issue panel): **critical** (red circle,
   bold red dotted arrow that flashes, with a large head) = breached, or at risk with critical urgency; **at risk**
   (orange triangle, solid orange arrow with a large head) = at risk below critical urgency; a healthy promise is
   never marked, whatever its score (a high score only makes the arrow bold). A Jira Blocks link that no
   promise covers is **magenta dashed** and labelled "no promise": a gap to agree on, not an urgency
   (thicker when the blocked task will finish late). Delivered promises are **cyan**. Grey Blocks links
   are not gaps: thin grey is a step inside one role (needs no promise), grey dots are a link whose
   promise the filters hide; clicking one says which, and shows the hidden promise. The box edges show what it waits on (left) and owes (right).
   Promises that go round in a circle (A → B → C → A) are drawn inside a shaded **Circular** frame, members
   stacked top to bottom, each marked ⟲; loops are also listed in the attention list and in the
   **Filters → Show → In a circular dependency** filter, because no team in a loop can finish first.
   Click a box, an arrow or a loop frame to highlight it and list its promises in the table under the map.
   Every list of promises is colour-coded and sorted by side: blue **Owes** first, then teal **Owed**,
   seen from the team selected on the map (or the team filter), otherwise from you. Try the filters, confirm a proposal from the **Commitments** tab, or click **New commitment**: pick a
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
     Project administrators also see **Archive…** (here and in the issue panel): it asks first, with an
     optional reason, then hides the promise everywhere (map, tables, issue panel, Teamwork Graph), stops
     scoring it and re-scores the promises that waited on it. Its history is kept. **More → Archived
     promises** lists them, to **Restore** one or **Delete** it for good. Members cannot archive; they
     propose a **Change** instead.
     **Accepting a new date opens Review changes:** every promise waiting on it that would no longer fit,
     with its new date (each waiting team still needs its own remaining work after the one before
     lands), the Jira due dates that should follow, releases that would ship late, and who will be
     told. Untick anything to leave it, then **Confirm N changes** once. Promises you may change are
     moved at once (you are the side waiting for them, or a project admin); the others are proposed to
     their other side. Everyone involved gets **one** summary comment, not one per promise, and the
     re-scoring that follows stays quiet. Try it on the backend developer's proposed date for the usage
     tables: the dashboard, QA's v3.0 sign-off and the v3.0 release move with it.
     In the demo, CloudHost has proposed moving its maintenance window, the backend developer the usage
     tables and QA the v3.0 sign-off: each is listed in the attention list with **Review**. QA has set
     its confidence in the v3.0 sign-off to low, and the prototype's date already moved once.
   - The attention list also lists changes waiting for your answer, **overloaded** teams (several promises
     due within 14 days and some already slipping), and for each loop the cheapest way out (which promise
     to re-plan), with **I am handling it** so others can see someone owns it.
   - **Suggestions** lists Jira Blocks links between different teams, people or projects that no promise
     covers yet (two in the demo). **Preview on map** draws one on the map in view, blue dashed, and
     highlights the two tasks (task map) or the two teams (team map) it joins. It says what would change:
     on the task map, the magenta link becoming a promise, both due dates, whether the blocked task is
     already late and which tasks further down it would protect; on the team map, a new arrow or one more
     on an existing pair, which promises would depend on it, and whether it would close a circular
     dependency. **See on the team map / task map** switches between the two. **Record promise…** opens New commitment
     already filled in. **Record all N…** records every suggestion as suggested (each still awaits its
     owner's confirmation; one with no due date is skipped), and **Dismiss all…** clears the list. **Not a promise**
     (on one suggestion) or **Dismiss all…** records the decision: the link is no longer suggested or counted, and the
     task map draws it grey dashed instead of magenta. The message offers **Undo**, and clicking that link on the task
     map offers **Suggest it again**. The
     **Blocks without a promise** button next to the filters highlights them all on the task map.
   - **Add a Blocks link yourself** between two demo tasks of different roles that are not linked yet
     (Jira: *Link issue → blocks*): within a minute Covenant comments on the blocking task, @mentioning its assignee, and the
     issue panel there offers the promise filled in.
   - **Track record** tab: the demo loads four months of earlier promises, so each role has a
     reliability score; the DevOps engineer comes out least reliable (1 of 4 kept).
   - **Teams** tab → **Team leads** (project admins): name a lead per team. A lead can confirm, propose
     and answer changes for their team's promises without being a project admin. Log in as the member
     after naming them lead of *QA engineer* to try it.
   - **More → Send weekly digest now** (project admins) sends each person their digest as a Jira email.
   - On a task that blocks (or is blocked by) another team's task with no promise between them, the
     issue panel asks **"No promise covers it yet"** with the promise filled in from the graph: teams
     from Jira's Team field, a team label or Teamwork Graph's owning team; the date from the due dates;
     the owner from the assignee. Check the wording and date, then **Record this promise**.
   - **Show** filter: **My promises**, **Promised to me**, **A change is waiting**, **In a circular dependency**.
   - A promise whose source issue or comment you cannot open is hidden; **why?** next to the count says
     where it is and how to get access. One whose source was deleted is shown, marked **Source deleted**.
   - Covenant also reads progress from Jira: an issue moved to Done counts as delivered even without a
     resolution, more estimated work than days left marks the promise at risk, and an issue nobody has
     touched for a week adds urgency and prompts the owner with a check-in comment.
6. **Recover:** open the panel on an at-risk promise (for example the usage tables) and choose
   **Plan a recovery…**. With product area *billing*:
   - **Release to customers now** with the security review not approved → **Goes against a project
     decision** (billing changes need the security review first): it cannot be proposed.
   - **Let the waiting work start early with mocks**, waiting task the frontend dashboard, used for
     internal integration only → **Allowed**, and it makes the waiting work less late → **Propose for
     approval**.
7. Still in the panel, **Approve** the proposal, then **Carry it out**. Covenant re-checks it (approval
   under 24 hours old, the work and decisions unchanged, still helps), creates a linked
   `Covenant recovery:` task and a comment, and re-evaluates the promise.
8. **Teamwork Graph, reading:** in the panel, the commitment shows a *Teamwork Graph* block with the
   owning team and linked code activity. On the board, **More → Check delivery evidence** reads the graph for
   every promise due in the next two weeks; the demo tasks have no code linked, so the ones due within a
   week are flagged *"no branch, commit or build is linked"* and move up in urgency. To see real values,
   assign a demo task (for example the usage tables) to an Atlassian team and link a branch or commit
   from a connected repository (mention the issue key in a branch name or commit message), then check again.
9. **Teamwork Graph, writing:** once the connector is connected (step 1), the board's **More** menu
   says promises are published; a project admin can press **More → Sync to Teamwork Graph** to resend
   them all (the result says how many were accepted).

Demo video: `<YOUTUBE_DEMO_LINK>`

## Where AI would help (roadmap)

Covenant has no AI model today: every suggestion, score and plan comes from rules that can be read and
tested. These are the places an AI model would help, and how it would plug in. **Forge LLMs**
(`@forge/llm`, Atlassian-hosted Claude, called from Covenant's backend) needs no Rovo button; a **Rovo
agent** would add the same through chat when Rovo is on for the site. In every case the rules engine
still decides, and a person still confirms.

| Where | What a model would add | Today, without it |
|---|---|---|
| Capture from comments | Reads "we'll have the API ready for Mobile by Friday" in a Jira comment and proposes the promise (teams, date, deliverable) | New commitment, suggestions from Blocks links, and the link prompt |
| Suggestion wording | Writes the promise from both issues' summaries and descriptions, with why it matters | A fixed sentence from the issue keys, teams and dates |
| Recovery ideas | Proposes the plan that fits the situation | The person picks one of five plan types; the decision check and simulation are the same |
| Plain-language summaries | "Why is this at risk" and the weekly digest written as prose | Reasons and lists from the rules engine |
| Questions | "What does the backend owe, and what is at risk?" | The board's filters, map and tables |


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
3. Optional: set `TWG_SHARE_WITH_WORKSPACE=true` in `.env` to let everyone on the site see published promises
   in the graph (by default only the people involved in each promise can).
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
- `actions/`: shared operations behind the board and the panel (`create.js`, `remove.js`, `changes.js`,
  `changeSet.js`, `core.js` recovery checks, `evidence.js` Teamwork Graph evidence, `suggestions.js`)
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
- **Re-evaluate all** runs 25 promises per call and repeats until done; a board load still reads at most
  500 promises (filter by project to narrow the global page).
- The track record starts when Covenant is installed: promises closed before then are not counted (the
  demo adds an invented history so the tab has something to show). The close date is the day Covenant
  saw the issue done, which can be up to a day after it was resolved.
- The weekly digest is a Jira email "about" one issue (the most pressing one), so it goes only to people
  who can see that issue, and Jira's own notification settings apply.
- Recovery execution creates a follow-up task. It does not edit due dates or scope directly.
- Escalations run on Jira events and in the daily job, so a time-based one (for example 24 hours at
  risk) can fire up to a day late. Thresholds are Forge variables: `ESCALATION_REMINDER_DAYS`
  (default 5) and `ESCALATION_AT_RISK_HOURS` (default 24; set it to 0 to demo the escalation).
- Teamwork Graph is only read when someone views the panel, chooses **More → Check delivery evidence** (Teamwork Graph only accepts calls made as a user). Background jobs reuse the last saved
  evidence for up to 3 days. Activity counts stop at 25 results per query (shown as `25+`).
- Published promises are visible to the people involved in them, not to everyone who can see the
  Jira issues; `TWG_SHARE_WITH_WORKSPACE=true` widens that to the whole site.
