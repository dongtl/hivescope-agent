# Project workspace

[简体中文](../project-workspace.md) · [Documentation](../README.md)

HiveScope Agent starts with a conversation. Ordinary chat requires neither a run form nor an agent count. Use the default Personal space immediately; create a named project when related work needs a lasting home. A project organizes sources, teams and work. It does not merge every conversation into one model history.

## From discussion to execution

1. Start a chat in the selected project, ask a question or add sources.
2. Ask the assistant to invite independent perspectives, or start a discussion from Teams in the collaboration panel. Actual model participants receive read-only tools; a discussion needs no file-delivery contract.
3. The coordinator synthesizes recorded participant results. Its summary returns to the originating conversation and links to the discussion. Failed participants remain visible in tasks/logs and produce a partial outcome. The main assistant does not continuously occupy a model session polling for results.
4. A model may propose a project decision. Only human confirmation of the exact version makes it available to future contexts. Revision creates a pending replacement; confirmation supersedes the previous version. Withdrawal retains history and invalidates known consuming contexts.
5. Explicitly request execution and delivery to create independent business work with an existing independent verifier or human acceptance. A discussion response is not an accepted file deliverable.

Logical team identities persist. An idle team can receive a targeted message and start a fresh, limited model activity to answer it. The roster is not a set of permanently running model processes; running counts come from actual executor sessions. Private team-channel history belongs to that channel's activity and is excluded from main-assistant context.

## Sources, decisions and directories

Uploads initially belong to their conversation. Explicitly share an exact version in Project sources before other chats can read it. Original ownership, content digest and grant version remain traceable. Accepted outputs can also be shared explicitly. The core supports logical-team audiences; cross-work source exchange requires a request, acceptance and an actual grant.

Confirmed decisions reference exact evidence versions. Revoking a source blocks new reads, parks known affected work and requires input revision. Subsequent native sessions rebuild; application history and derived summaries cannot reintroduce known affected content. Owner history remains available for inspection. This does not erase provider-held content or downloaded copies, or infer unrecorded external dependencies.

A connected directory snapshot can be explicitly shared and adopted in another chat. Every adopter gets an independent copy and connection identity. Commands and automatic writeback cannot exceed the original grant; existing diff review, original-version comparison and conflict protection still apply. Commands run with the current OS user's authority, not in an OS sandbox. See [Local workspaces](local-workspaces.md).

## Inspecting and intervening

Open the collaboration panel at any time, including before any task exists. Switch between This chat and Entire project. Inspecting another chat's work does not change the composer's send target. Resize with a pointer or keyboard on desktop; return to chat on mobile.

Panel width follows the actual available browser layout, using 42% by default and responding to window or sidebar size changes. Manual resizing stores a proportion; old fixed-pixel preferences are ignored. Narrow screens use the full width, and returning to desktop restores the previous proportion.

Every work retains the eight complete inspectors: live collaboration, team chat, tasks, members, requests, sources/outputs, logs/diagnostics and replay. Needs your attention gathers original human questions, proposed decisions, escalated coordination requests, blocked work and uncertain writeback. Requested stopping and confirmed stopping are distinct facts. Reconcile uncertainty before retrying effects.

Rename, archive, delete to Trash and restore projects. Archived projects remain inspectable but admit no new model work. Deletion requires settled executions, channel replies and local writes. Independently deleted child records retain their own restore identity. Personal space cannot be archived or deleted.

## Runtime and extension boundaries

The current runtime uses one machine and a single SQLite writer. The project activity index supplies an append-only global cursor with pagination and reconnection; original work/conversation streams retain their own sequence numbers. Logical teams, work, native scopes and activations are distinct. Accepting a cross-work request neither completes delivery nor transfers an active worker's lease.

The runtime manages model, process, tool and storage budgets. Users need not predict bee counts. Multi-machine scheduling, OS-level sandboxing, OCR, built-in web search and general multi-provider support remain unfinished. A thousand-member fixture measures data/projection behavior, not a thousand concurrent live model calls.

Native responses use the official Harness output allowance unless `HIVE_MODEL_MAX_TOKENS` explicitly sets an output limit; the configured provider/model must accept any explicit value. This is distinct from the context window or file-read budgets. A member hitting its output limit remains failed/partial rather than turning a truncated response into complete success.

[Validation](project-workspace-validation.md) · [Conversation context](conversation-context.md) · [Coordination](coordination.md)
