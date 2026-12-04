# V2: conversation-driven adaptive teams

[简体中文](../product-runtime-v2.md) · [Documentation](../README.md)

This is the original product design, retained as a target. By 2026-12-03, independent conversations, upload, native Harness, team communication, scoped controls, acceptance and event projection were implemented and reviewed. [Validation](v2-validation.md) determines actual support; future proposals below are not automatically capabilities.

## 1. Problem and product goal

The earlier entry required a run, team configuration and member capacity. Chat belonged to runs and inputs were pasted. Users had to solve internal organization before asking for work, while JSON responses were not complete file-delivery acceptance.

Users should discuss, provide sources and request results naturally. The system chooses direct answers, tools, delegation and later organization changes, delivering checkable outputs. Team size emerges from work, capability, resources and coordination benefit. End users get the workbench; developers get embeddable runtime/adapters/policy/events. Both operate the same core.

## 2. Configuration ownership

| Input | Ordinary user | Framework/deployer |
| --- | --- | --- |
| Goals, sources, expected results, corrections | Express in conversation | Preserve provenance and contracts |
| Member count, initial sizes, growth, depth | No required form | Organize dynamically; policy overrides available |
| Models, credentials, tools, directories | Configure connection/workspace once | Verify capabilities and narrow inherited grants |
| Waiting/cost preferences | Optional natural preference | Select strategy; show money only with actual usage/pricing |
| Concurrency/process/rate/resource limits | No prediction required | Deployment-wide admission |
| Logs, counts, decisions, replay | Inspect any time | Emit actual events/reasons |

Hiding the old member form under “advanced” would not complete the redesign. Hard resource protection remains; queueing, reuse, contraction and tradeoffs belong to the runtime, not a request for users to add agents.

## 3. User journey

1. Open a blank chat without a run/team.
2. Attach files or select an authorized project; text-only, file-only and mixed messages work.
3. Distinguish discussion from execution intent. Feasibility analysis may remain a discussion; processing files into a report is work.
4. Create an execution when needed, binding goal/input/output/constraint versions. Let the system form its organization.
5. Continue chatting, supplying sources, asking progress, revising and pausing the relevant scope during work; report actual effects.
6. Deliver files/results as messages. Completion does not close the conversation.
7. Allow multiple executions per conversation. Use explicit IDs for concurrent work and clarify only ambiguous targets.
8. Keep new chats independent. Reuse project material only by selecting its scope; no automatic cross-chat message/file sharing.

No routine single/multi-agent selector or dependency/team form is required. Developer APIs retain explicit workflows for integration and experiments.

## 4. Objects and lifecycles

Workspace is an optional durable project scope with directories/material/tools/output locations. Conversation preserves messages, references, preferences, executions and summaries. Execution is one versioned work contract with inputs, acceptance and ending reason. Task is an independently checkable unit with dependencies, versions, scope, attempt, lease and outputs. Team is a temporary nested cooperation scope independent of its lead process. Agent is a continuing logical identity; model calls and processes are separate resources. Artifact binds versions to origin/evidence. Events/decisions record facts, causes and effects.

Task life is not one model response; conversation life is not one execution; team life is not lead survival. Necessary state/outputs remain after release.

## 5. Organization and scheduling

Models interpret and propose; runtime validates feasibility, permissions, versions and resources. Begin with explainable rules and replaceable policy interfaces.

Delegation needs a concrete output, capability, visible input and acceptance condition. Independent work/context/capability boundaries justify members/teams. Simple chat may remain with the main assistant.

Growth needs ready work and distinct scope. Check dependencies, grants, tools, write conflicts and resource quotas; prefer suitable idle members. Adding members cannot directly solve missing facts, unavailable tools, shared-file conflicts or dependency waits. Choose help, waiting, capability repair, scope separation or serial execution accordingly.

Release active resources after work; preserve necessary state before team retirement. Contract/serialize when overhead or duplication rises. Incremental changes and cooldowns prevent churn; initial thresholds are hypotheses requiring calibration.

Ready tasks, capabilities, compatible write scopes and resources determine execution concurrency, independent of the logical tree. Interactive messages/control get priority while fair queues preserve background progress. Queue, execution, human wait and pause durations differ.

Decisions should record `reason`, `workIds`, `resourceObservation`, `policyVersion`, `expectedBenefit`, `resultingChange`, label estimates and later compare actual duration/usage/acceptance. The visualization reads real events rather than decorative agents/messages.

## 6. Stable cross-team work

Requests carry sender/receiver/problem/evidence/affected work/acceptance. Responses accept, counter, reject or escalate. Use directed messages and visibility-filtered subscriptions rather than broadcasting full histories. Shared facts bind provenance/version/scope and invalidate affected dependencies when updated. Leads adjust locally; transfers need receiver acceptance; coordinators handle global disputes. Branch pause leaves unrelated branches running.

Bound evidence-free repeated negotiation/rework, retain finished portions and identify the missing business fact before escalating or changing methods. Detect dependency cycles, mutual waiting and prolonged lack of substantive progress; heartbeats/message counts alone do not count. Queen/leads wake for events; runtime handles ordinary delivery/admission.

## 7. Files and tools

Store originals with versions; messages hold references. Distinguish upload/parse/ready/failure/update. Success storing a file is different from model readability. Parse on demand with page/line/record references; give tasks scoped retrieval rather than repeatedly pasting all files.

Adapters declare tool inputs/results/cancellation/permissions/timeouts/side effects. Do not advertise unverified capabilities. Work happens in task copies/branches and returns patches/versions. Hinted write scopes do not prevent conflict: publication must check baselines, merge overlaps and reverify.

Initial reliable formats were text/code/CSV. Add PDF/Word/Excel/images independently and report actual parser capabilities. The later [local workspace guide](local-workspaces.md) covers PDF extraction and separately authorized commands; OCR remains absent.

## 8. Harness reuse and evidence

Reuse established Harness models/tools/sessions/context/interruption through adapters. HiveScope Agent owns cross-worker organization, contracts, versioned outputs, publication, recovery and observation. The initial JSON-per-attempt adapter alone did not prove persistent tool workers.

M0 must exercise actual multi-turn sessions, source reads, file creation, testing, inflight interruption and restart continuation on the installed version. Upstream feature lists are not integration evidence. DeepSeek Harness already has sessions/subagents/shared DAGs/version checks/scope hints; reuse available parts and concentrate extensions on organization, cross-team contracts and recovery.

## 9. Consistency and recovery

Commit checks task revision/attempt/owner lease/input and artifact versions. Stale or duplicate responses cannot overwrite current work. Interruption retains committed outputs/checkpoints; restart restores unfinished work/wait causes. New requirements become scoped versions rather than automatic global redo.

Prepare, freeze, check, accept and publish are separate stages. A model saying “done” is not publication. Model review is a quality signal; independent tests/humans can remain final gates. Command deduplication does not mean arbitrary external effects execute exactly once: use idempotency/receipts/queryable outcomes or retain unknown effects for reconciliation.

## 10. Hypotheses, not proven advantages

Test whether adaptive organization reduces overhead relative to fixed teams at matched quality; version checks limit error propagation; decoupled identities allow recovery without duplicate formal delivery; evidence-based replay explains growth/rework/blockage; and the same policy spans domains while tools/verifiers hold domain rules.

Compare one worker, fixed teams and adaptive teams with matched inputs/model/tools/budget. Measure independent success, duration, tokens, tools, rework, human interventions and recovery. Initial rules do not establish optimal scheduling or unlimited scale.

## 11. Redesign boundary

Replace run-bound chat with independent conversations; pasted material with immutable files/references/tools; user-provided staffing with ready-work/resource policy; JSON-only attempts with validated persistent tool loops; body/source IDs with independently accepted files/patches/test results. Retain existing DAG/request/event/recovery foundations.

Policy observes readiness, blocking, write/input conflicts, capability, quotas, timing and feedback. Actions include reuse/delegate/grow/merge/serialize/transfer/escalate. Hard constraints precede estimated benefit; estimates and outcomes stay distinct. Limits cause queues/contraction, not automatic user staffing requests. Unknown money remains unknown.

## 12. Original implementation gates

| Gate | Required behavior |
| --- | --- |
| M0 Harness/protocol | Actual multi-turn read/write/test/interrupt/recovery and stale submission rejection |
| M1 conversation/files | No task form for chat; uploads do not create work; chat continues after completion; explicit unsupported formats |
| M2 intent/intervention | Start work from clear intent; additions/revisions/pause target the correct execution |
| M3 organization/fairness | No member-count input; expand for independent work, choose appropriate blocking action, contract and explain |
| M4 artifacts/recovery | Cross-file work, conflicts, inflight interruption, restart, new inputs and independent acceptance |
| M5 controls/endurance | Retain all results; compare three policies; long multi-chat resource curves and classified failures |

Expand only after each gate has evidence. Prototypes cover blank chat, upload, discussion, ongoing work, questions, results and next work. Core semantics and UI entry must pass together. The later delivery stages use their own labels; these original target labels do not certify completion.

## 13. Existing data and references

Retain old events/history/requests/dependencies/recovery cases. Add conversation/file entities with incremental migration and adapt old executions. Legacy staffing parameters remain compatibility/experiment APIs. `/` is now chat; `?run=<id>`/`?view=legacy` retain V1, sharing writer/admission. Old records do not acquire fabricated multi-turn/native/organization history. Production data is not an isolated test fixture.

Design references: [Claude Code subagents](https://code.claude.com/docs/en/sub-agents), [Anthropic multi-agent research](https://www.anthropic.com/research/multi-agent-research-system), and local upstream DeepSeek Harness subsystem/SDK guides. Their descriptions inform constraints; their performance numbers are not claimed here. Installed support comes from M0. Historical V1 regressions/controlled demos did not establish this entire design or superiority over other systems.
