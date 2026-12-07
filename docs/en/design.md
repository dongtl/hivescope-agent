# HiveScope Agent architecture

[简体中文](../design.md) · [Documentation](../README.md)

The default entry is a persistent conversation. The current core is described first; V1 remains for compatibility in the second part. See [legacy usage](legacy-v1.md) and [implemented V2 evidence](v2-validation.md).

## V2: conversation, organization and delivery

```mermaid
flowchart LR
 U[Conversation and original materials] --> C[Persistent main assistant]
 C -->|Explicit execution intent| R[Runtime commands and transactions]
 R --> T[Teams, members, versioned tasks]
 T --> G[Shared model/process/tool admission]
 G --> H[Native Harness and scoped tools]
 H --> F[Frozen candidate files]
 F --> V[Registered verifier or human review]
 V -->|Pass with current versions| A[Published material versions]
 A -->|Explicit grant| T
 R --> E[Committed events and allowed entity changes]
 E --> P[Live projection and replay]
 U -->|Scoped control, amendments, team chat| R
```

Conversation is separate from Execution. Chat, upload and native reply attempts have independent lifecycles; one conversation may contain multiple works. Ordinary model text cannot mutate domain state: controls/revisions need command receipts. Ambiguous active-work targets require selection.

One Store owns a coordinator-level SQLite lock. V1/V2 share a writer and resource gates. Entities/events/command receipts commit atomically; immutable caches and observers update only afterward. Main native history, private team history, versioned material and runtime state persist separately.

An Agent is a stable identity; an Activation binds native session/tool scope. Model/process slots are deployment resources. Organization policy creates teams/work; the scheduler creates attempt leases after admission. Queue time is separate from execution. Unconfirmed stops retain occupancy.

Publication binds execution, task version, input digest, attempt, owner and lease. A trusted verifier checks frozen candidates. Producer updates invalidate affected downstream inputs. Conflicting same-path baselines create merge work, preserving published versions and unverified candidates.

Teams negotiate through requests, answers and sharing. Accepting an offer is not a material grant: a specific version needs its own receipt. Partial sharing need not wait for an entire upstream contract. Bounded no-progress negotiation escalates to a human.

Team chat is a real read-only native turn, including during business pause; chat text cannot publish business files. Broadcasts reach each team; private messages stay local. Work/chat show their distinct completion evidence.

Replay consumes allowed entity deltas recorded at commit, never future snapshots. It checkpoints every 500 events, applies ordered gap fills and batches arrivals for 50 ms. Historical cursor and live head stay separate. Detailed members cap at 120; others aggregate and exceptions remain paginated. Older V2 logs without deltas do not acquire invented organization history.

Tools, verifiers, Harness and storage are extension boundaries. Node/CSV are built-in checker plugins; core organization, negotiation and replay do not depend on those domains. [Local workspace tools](local-workspaces.md) now offer separately authorized same-user commands. A new tool still needs a handler, MCP descriptor and scope authorization. These controls are not an OS sandbox.

## V1 compatibility architecture

V1 takes a goal, source material and online-capacity budget. The queen creates teams; leads claim outputs and may create squads within budget. Members have independent context; published contracts/results follow dependencies. The monitoring questions are: who is doing what, who waits for what, who exited and who inherited the task, and which outputs actually passed acceptance?

The repeatable initial fixture migrates timeout parameters from seconds to milliseconds across a contract, independent modules, documentation and integrated acceptance. It uses sample copies. The entity/event model is reusable for other goals.

| Role | Responsibility | Durable record |
| --- | --- | --- |
| Queen | Team goals, budgets and cross-team arbitration | Goal, tree, budget, decisions |
| Lead | Local decomposition, ownership and delivery | Parent, scope, tasks |
| Worker | Scoped tools and candidate submission | Team, current task, heartbeat, exit cause |
| Verifier | Contract checks and rejection reasons | Report and accepted version |
| Service | Atomic capacity/ownership/reassignment/events | SQLite log and authoritative task state |

Every level follows goal/resource/output contracts. Necessary versions, outputs and decisions are shared; personal drafts remain in task workspaces. Team identity survives lead replacement.

A typical fixture run creates separate code/documentation work, publishes a shared conversion rule, runs independent module tasks, then checks the complete output. Deliberately terminating a worker/lead records the cause and reassignment. Accepted results stay valid and are counted once; only the current attempt may submit. Finished teams release slots; history retains timings, artifacts and failures.

## States, diagnostics and visualization

Online means registered/recent heartbeat, not proven progress. Finished means handed off/released; abnormal exit records process failure, heartbeat loss or injected fault. Dependency wait names the delivery, owner and start time. Blocked names failure/handoff/recovery conditions. Running identifies the valid attempt; delivered/rejected links actual persisted acceptance evidence. Normal waiting, abnormal blockage and browser disconnection remain distinct; disconnection shows the last update time.

Overview shows goal/status, online/blocked/exited/delivered counts and a drill-down team tree. Large teams aggregate with text/shape as well as color. Diagnostics prioritize failed/manual-recovery root tasks and identify exiting/replacement members plus measured handoff duration; promotion has its own event.

Replay supports event steps, seek and autoplay. It reconstructs state through the selected event, including counters and member IDs during exit/handoff. Nodes open historical team details. Mobile defaults to a layered list and can switch to the organization chart.

Task details combine assignments, handoffs, versions and acceptance. Shared conversion contracts identify fields/multipliers; integrated checks count actual modules. Human-readable views and downloadable JSON come from the same artifact. Event search supports type/exception/entity and structured raw records.

## Persistence, recovery and scale

The data path is runtime→SQLite atomic state/event commit→SSE→browser. Each run has an ID and monotonic sequence. Initial snapshots plus sequence-based reconnect fill gaps. Restart loads committed state and reassigns unfinished attempts. Team/output identity survives lead exit. Budgets include every active role; excess work queues.

The initial single-machine/SQLite/browser release has a rule-based offline fixture and a separately labeled real DeepSeek Harness mode. Acceptance covers capacity, actual member correspondence, lead replacement, preserved accepted counts, dependency recovery, SSE/restart and artifact/UI agreement.

Controlled comparisons must fix input/model/resources and record acceptance, time, rework and actual usage. Synthetic throughput remains separate from real-model scale. No general speedup follows from a fixture.

## Autonomous coordination addition, 2026-12-02

The general goal workflow gained help, supplemental work, local split, staffing/lending, receiver review, revision, transfer, escalation and goal changes. Event-woken leads/queen share existing Harness budgets; runtime checks precede changes. The request view exposes proposals/results and human decisions; chat links requests, task details retain versions, replay records loans/rework/pause. Backpressure keeps drafts rather than repeating model calls. See [coordination protocol and controlled model evidence](coordination.md).


## Domain acceptance from chat

Register a checker in the same VerifierRegistry passed to the main conversation and executor. Chat-selectable definitions supply conversationSpec (purpose and parameter example), synchronous normalizeAcceptance(value, {inputs, resolveInput}), materialRefs(acceptance), and the existing supports/verify functions. Return a JSON contract with the registered verifier ID. resolveInput pins exact kind/id/version/digest values; materialRefs declares every input version actually used by verification. Independently compute results from pinned sources rather than comparing model-reported claims of correctness.

Work creation and revision share this entry. Unknown explicit IDs, conflicting kind/verifierId values, wrong source versions and asynchronous/non-JSON results fail explicitly. A workspaceRef field in a custom contract does not turn it into a project test or human review. Existing CSV, original uploaded/project tests, drafts and human acceptance retain their own permissions and input checks.

Chat normalization, material declarations and support checks participate in the verifier fingerprint, requiring new evidence when that contract changes. Core-only definitions without conversationSpec remain available through embedded/core APIs and are not auto-selected by chat. Extension code is trusted server-side code; its author manages semantic versions, external checker configuration and immutable source dependencies.
