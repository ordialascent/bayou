# Bayou: primer

## What Bayou is

Bayou is a workspace where AI agents do recurring work along flows that a human designs. Today, a pre-bayou version exists and runs on Jira, GitHub, Airtable and scheduled Claude agents. That works, but Jira is slow, uses a lot of tokens and is too coarse for agents to work in (comments, for example, can only be fetched all at once or not at all). Bayou is meant to replace that setup, one project at a time, until all that's left is a set of scheduled Claude agents that enter Bayou.

Bayou is built for the agent first. Being efficient for the agent comes before how the data looks to a human. Bayou should be open for others to use and host.

## Concepts

- **Flow:** a graph of steps with one or more entry points.
- **Entry point:** where an agent comes in, for example `bayou.enter(calories.log)`. The agent can be in a chat with the user or running on a schedule.
- **Step:** one node in a flow. There are two kinds:
  - **Prompt step:** an instruction that the agent in the session acts on.
  - **Script step:** code that runs when the flow reaches it, with no model involved, and then moves on by itself. It can choose the next step depending on a condition.
- **Transition:** an arrow from one step to the next. It can carry a condition, and it carries on whatever a script step outputs.
- **Thing:** a resource that steps can use. For now there are two kinds:
  - **Plaintext:** stored locally, scoped either **local** (one project) or **global** (all projects).
  - **Database table.**
- **Inject (thing → step):** the thing's contents go into the step's prompt.
- **Access (step → thing):** the agent can read and write the thing when it decides to while in that step.
- **Visibility:** the agent only sees a thing if a step injects it or gives access to it.
- **IDs:** Jira-style, a project prefix plus a number (for example `CAL-12`). Transitions refer to steps by ID.

## Design requirements (MVP)

1. A node-based web canvas where the user can create and edit flows, steps, things, transitions, injects and accesses.
2. A structured, text-based form of the same flows that Claude can read and change itself. The canvas and the text form are two views of the same flows.
3. Agents reach Bayou through an MCP server: they enter a flow, move from step to step, and use the things their current step allows.
4. Moving between steps should cost as few tokens as possible: the agent gets only the current step's prompt and what that step injects.
5. Script steps are deterministic and run with no model involved.
6. Database tables can have values that update automatically when other data changes. For example, Days recomputes the moment a row is added to Meals.
7. The MVP should be production-ready, kept to the smallest scope that covers the use case below.
8. Bayou and the calorie project share one repo for now, but are strictly separated: Bayou's core contains nothing calorie-specific, and the calorie project lives in its own folder, so it can move to its own repo later without changes. The MVP version may possibly stay in the main repo as an example project for future users.

## MVP use case: calorie logging

The user ("Chris" in the diagram) logs what he eats in a chat. He can also ask what he can still eat. Each night, a scheduled agent called "David" (in reference to David Goggins, copying his drill-sergeant-style tone and energy) looks at the day's numbers and sends him a blunt push notification, either scolding him or giving him credit.

```mermaid
flowchart TD
  classDef entry fill:#ffffff,stroke:#2b8fd6,stroke-width:3px,color:#000
  classDef prompt fill:#79C2F0,stroke:#79C2F0,color:#000
  classDef script fill:#79C2F0,stroke:#0b4f80,stroke-width:2px,stroke-dasharray:6 3,color:#000
  classDef thing fill:#8CE2D0,stroke:#8CE2D0,color:#000
  classDef global fill:#8CE2D0,stroke:#1f6f5c,stroke-width:3px,color:#000

  subgraph LOG["Flow calories.log: Chris ate something"]
    direction TB
    L0(("ENTRY<br/>chat agent calls<br/>bayou.enter calories.log<br/>with text or photo"))
    L1["PROMPT<br/>Work out what was eaten, how much and when.<br/>Look nutrition values up online, never from memory.<br/>Save one Meals row with sources.<br/>Ask Chris only if it is unclear."]
    L2{{"SCRIPT<br/>Read the meal's day from Days.<br/>Has David already closed it?"}}
    L3["PROMPT<br/>Confirm the entry in the chat.<br/>End with today's budget."]
    L4["PROMPT<br/>HOTFIX: tell Chris the meal went into<br/>a closed day, and how the day's total<br/>and running debt now differ from<br/>what David reported.<br/>End with today's budget."]
    L0 --> L1 --> L2
    L2 -- "no" --> L3
    L2 -- "yes" --> L4
  end

  subgraph ASK["Flow calories.ask: Chris wants to eat something"]
    direction TB
    A0(("ENTRY<br/>chat agent calls<br/>bayou.enter calories.ask<br/>with what Chris wants to eat"))
    A1["PROMPT<br/>Look nutrition values up online.<br/>Tell Chris how much of it fits<br/>into today's remaining budget.<br/>Log nothing."]
    A0 --> A1
  end

  subgraph DAVID["Flow calories.david: nightly"]
    direction TB
    D0(("ENTRY<br/>scheduled agent calls<br/>bayou.enter calories.david"))
    D1{{"SCRIPT<br/>Close the day: mark it as closed<br/>and store a snapshot of its numbers.<br/>Pass on kcal vs budget, running debt,<br/>7-day average, trend"}}
    D2["PROMPT<br/>Be David: scold or credit Chris<br/>based on tonight's numbers.<br/>Never repeat an earlier message.<br/>Send it as a push notification<br/>and append it to the message log."]
    D0 --> D1 --> D2
  end

  MEALS[("Meals")]
  DAYS[("Days<br/>aggregated automatically<br/>whenever Meals changes;<br/>closed flag + snapshot")]
  DLOG[("David messages")]
  NRULES("nutrition-rules<br/>local")
  BRULES("budget-rules<br/>local")
  PERSONA("david-persona<br/>local")
  NOTIF("notification-rules<br/>GLOBAL")

  MEALS == "auto-aggregates" ==> DAYS

  NRULES -. inject .-> L1
  L1 -. access .-> MEALS
  L2 -. access .-> DAYS

  NRULES -. inject .-> A1
  A1 -. access .-> DAYS

  D1 -. access .-> DAYS
  PERSONA -. inject .-> D2
  BRULES -. inject .-> D2
  NOTIF -. inject .-> D2
  D2 -. access .-> DLOG

  class L0,A0,D0 entry
  class L1,L3,L4,A1,D2 prompt
  class L2,D1 script
  class MEALS,DAYS,DLOG,NRULES,BRULES,PERSONA thing
  class NOTIF global
```

**Legend:**

- Solid arrow: a transition. A label on it is the condition for taking it.
- Rectangle: a prompt step. Hexagon: a script step. Circle: an entry point.
- Mint, rounded: a plaintext thing. Mint cylinder: a database table.
- Thick arrow between tables: an automatic aggregation.
- Dotted arrow pointing into a step: inject. Dotted arrow pointing out of a step: access.

**Design decisions:**

- **budget-rules** is the one place the budget definitions live: the budget, debt and the protein target. The aggregation reads it, and David reads it to understand the numbers. The rules aren't kept a second time anywhere else.
- **Closing a day** saves a snapshot of the numbers David reported. If a meal is logged into a closed day later, the totals still correct themselves automatically. The hotfix branch compares the new totals with the snapshot and tells the user what changed.
- **nutrition-rules** is shared by `calories.log` and `calories.ask`.
- **Data:** Bayou starts with empty data. (For testing, the flows can run against the live data in the existing Airtable Food Log. This will be done in separate testing sessions that have all necessary connections.)
- **Notifications:** David runs as a scheduled Claude agent that can send push notifications, so sending is part of his prompt. Bayou has no notifications of its own in the MVP.
- **Schedule:** a day runs from 00:00 to 24:00 in the user's time zone (a setting, not hardcoded). David runs daily at 21:00 and closes the day. Any meal logged into a closed day, whether later that evening or backdated, goes through the hotfix branch.

## Your part

- You make the implementation decisions: tech stack, hosting, the MCP design, the text format for flows, and the database.
- You implement, after checking in.
- Keep in mind:
    - The flow-traversal should be maximally token-context-speed efficient for the running agent.
    - The visual node-based canvas shall be human friendly, while the text-based version shall be agent-friendly, so both can easily iterate on flows.

## Long-term vision

Bayou should eventually be app infrastructure as well as a workspace for building apps. An app (iOS, android, web) runs on a production Bayou: its flows are the app's backend, with local agents where judgement is needed. A separate development Bayou is where agents improve that app, and could one day improve Bayou itself.
This is to be noted as a north-star without any set principles or decisions, although the following point could be an influence on the MVP's design choice:
- The text form of a flow is the deployable artifact: it is versioned, and a development instance can promote it to a production instance.
