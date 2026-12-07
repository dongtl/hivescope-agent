# Autonomous coordination

[简体中文](../coordination.md) · [Documentation](../README.md)

Custom-goal workflows let teams request work, receiving teams decide, and the runtime apply checked changes. Leads and the queen use DeepSeek Harness; coordination, ordinary work and free chat share model budgets. Every decision has a request ID, SQLite record, team-channel entry and replay event.

| Request | Decision authority | Effect |
| --- | --- | --- |
| help | Lead holding the material/capability | Share an answer or create supplemental work; the source waits for it |
| revision | Producing lead; disputes reach the queen | Increment versions, retain old outputs, invalidate affected running/delivered downstream work |
| split | Local lead | Create real same-team/child-team tasks; parent waits for all and then summarizes |
| staff | Local lead; out-of-scope requests reach the queen | Create within capacity, or ask a donor team to lend an idle member and return it afterward |
| transfer | Receiving team; queen resolves disputes | Change ownership after acceptance, rerun and invalidate downstream work |
| review | Business-dependent downstream team or queen | Hold candidates as drafts until accepted; rejection requests producer rework |
| conflict | Related teams, then queen/human | Directed negotiation, bounded escalation and explicit operator decisions |
| goal | Operator supplies a goal; queen checks | Preview downstream impact, interrupt affected attempts, version outputs, optionally add work |

Whole swarms and individual teams can pause. Team pause includes descendants and freezes related request timers. One failed task waits for correction without immediately terminating unrelated teams.

## Lifecycle

```mermaid
flowchart LR
 A[Member identifies a gap] --> B[Request with acceptance conditions]
 B --> C[Receiving lead model]
 C --> D[Answer or arrange work]
 C --> E[Concrete counterproposal]
 E --> F[Negotiate]
 F --> G[Queen decision]
 G --> H[Human decision if needed]
 D --> I[Runtime checks scope and versions]
 G --> I
 H --> I
 I --> J[Change tasks or membership]
 J --> K[Record events and continue]
```

Models propose structured decisions. The runtime checks target versions, ownership, dependencies and capacity. Leads wake for requests or completed supplemental work; there is no continuous idle thinking loop.

## Defaults and boundaries

- Custom model runs enable autonomy/review by default. Historical runs and migration examples retain their old behavior; scheduling benchmarks explicitly set `autonomy:false`.
- A team begins with two online slots and can grow to four under its lead. Descendants share parent capacity. Requests beyond local authority reach the queen, still bounded by the operator's global limit. These are runtime policy limits, not a required ordinary-chat setup form.
- All runs share 16 executor processes and eight model slots by default. Member identities are independent of reusable processes; each attempt rebuilds its workspace/input/session.
- Defaults allow 64 open requests, eight ordinary help requests per task version and two counterproposal rounds. Timeout, repeated failure or non-convergence escalates. The `autonomy` policy can adjust these bounds.
- Full queues retain candidates/requests and wait, without rerunning the worker model. Coordination receives scheduling priority.
- Initial and appended plans together allow 1024 business tasks, plus planning/report work and up to 4096 coordination tasks. A local split creates at most 16 tasks and defaults to four levels.
- Team-private material follows team paths and ancestor grants. Other teams receive only explicitly shared answers, drafts or dependency outputs. Chat is filtered by channel. These are application boundaries on one machine.
- Model review can identify semantic problems but depends on evidence/model quality and adds calls. Arbitrary convergence, speedup and lower cost are not established.

## Model protocol

Ordinary work may return `title/body/handoff`, `askHuman`, or a request. IDs must come from the supplied directory:

```json
{"request":{"kind":"help","targetTeamId":"group-2","reason":"This team holds the required raw records","evidence":"The delivery lists materials but omits counts","acceptance":"Provide counts and traceable record IDs"}}
```

Leads/queen return `decision` and `message`. Decisions are `answer`, `approve`, `decline`, `counter`, `escalate`, `human`, optionally carrying `plan`, `count`, `donorTeamId`, `question`. Plan entries have `team`, `title`, `after`, optionally `instructions`/`acceptance`. `after` references earlier entries in that plan only; the runtime also checks the actual dependency graph.

## Versions, recovery and interfaces

Requests bind source/target task versions. Rework retains old outputs, advances affected/downstream versions and invalidates old requests. Submission checks task, attempt, owner and input version. Late review receipts cannot clear a member's newer assignment.

Human requests/decisions use `clientId`; decisions also match request `version`. Duplicate identical operations return the existing result. Goal changes require `expectedVersion` and `clientId`. SQLite commits state/events together; storage version 3 stores request entities and accepts version 2/older snapshots. New tasks write their own entities; dependency changes emit events. Restart restores committed requests, versions and pauses and reassigns interrupted attempts.

- `POST /api/runs`: boolean/policy `autonomy`; `teamInputs` contains team paths and text.
- `POST /api/runs/:id/requests`: `clientId`, `sourceTaskId`, preferably `sourceRevision`, and protocol fields.
- `POST /api/runs/:id/requests/:requestId`: human-pending decisions only, with `clientId`, `version`, `decision`, `message`.
- `POST /api/runs/:id/goal`: `clientId`, `expectedVersion`, `goal`, `affectedTaskIds`.
- `POST /api/runs/:id/control`: `pause-team`/`resume-team`, with team `id`.

Coordination requests show reasons, evidence, acceptance conditions, proposals, history and created tasks/members. Human decisions and goal changes stay there. Chat links to requests; task details include versions; replay includes counters, invalidation, splits, loans and recovery. Request/task/event lists paginate.

## Controlled real-model evidence

On 2026-12-02, `deepseek-v4-flash` corrected a deliberately incorrect draft. Materials explicitly required the team protocol; production code did not branch on the domain/team names. Four initial business tasks gained two parallel subtasks, plus planning/reporting and ten coordination tasks. Nine requests and 21 real calls completed in 117112 ms with no call failures or duplicate deliveries. One downstream revision updated three business-task versions; cross-team help followed, and a lead created two members. Their subtask calls overlapped by 5193 ms. Original private material and explicit shared-answer boundaries were checked. This establishes actual controlled state transitions, not open-task autonomous success rates.

```powershell
node scripts/autonomy-demo.mjs
node scripts/verify-autonomy.mjs
```

These commands require model configuration and spend quota. Local results remain in `data/benchmarks/`. Outputs/paths/duration can vary; verification checks actual logs and does not invent cooperation. That historical round had 34 tests for recovery, coordination, private inputs, revisions, transfer, lending, idempotency, stale decisions, backpressure, persistence and replay. A real-subprocess preset-rule test exercised 128 business tasks/128 reviews and one coordinator exit; it tests scheduling, not model quality. `tests/autonomy-browser.mjs` covers real-run presentation, mobile, decisions, goal changes and chat links.

Sibling dependencies explicitly declared by the same coordinator receive only their exact independently verified artifact versions after those outputs return to that coordinator. The runtime records `scope.dependency_inputs`. Raw sources and private chats are not included. A newer publication does not replace a pinned historical dependency. Unrelated peer sharing retains its accepted-request and explicit-grant flow.
