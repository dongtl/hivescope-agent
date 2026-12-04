# Conversation management and compact detail validation

[简体中文](../workspace-management-validation.md) · [Documentation](../README.md)

2026-12-03 historical acceptance. The unified product added conversation rename/delete, work-record deletion and recoverable trash. Saved titles allow 80 Unicode characters; the sidebar shows up to 20 plus an ellipsis. Original messages remain intact.

The work description starts at 96 px, collapses to 50 px and supports pointer/keyboard resizing from 64–224 px. It scrolls with the content; all eight work views remain in a single navigation row. Pen structure and desktop/390 px browser checks were used; actual styling follows browser acceptance.

## Independent review and fixes

A project-only, credential-free, read-only review of `8c49f04..ae40afe` found no Critical issues and seven Important issues, fixed in one pass:

1. Pending team replies without tasks, ready reply tasks and legacy chat chains prevent deletion while busy.
2. The main assistant rechecks target visibility when using persisted bindings; runtime commands/commits reject hidden work too.
3. Legacy writes recheck visibility after reading the body. Runtime commit checks protect controls, amendments and asynchronous artifact updates, so late bodies cannot revive hidden work.
4. Retired workers retain stop evidence. Protection clears only after worker exit and known assistant-process termination. Unconfirmed stops persist across restarts.
5. Windows poll management versions every two seconds. A remote deletion clears stale content and disables send/upload; unsent drafts remain in that window and return after restore.
6. A management commit forces a fresh index request and invalidates older ones. Normal polling still coalesces. The original eight-second slow-index regression passes.
7. Each deletion has a unique `deletionId`. Restore names that deletion and reuses its operation ID. An old restore retry cannot undo a later deletion.

Six backend race cases and separate multi-window/slow-index cases failed before fixes and passed afterward. An added test covers unconfirmed stops across restart. On Windows, a SIGTERM-terminated worker sometimes lacked a `close` event; OS `exit` plus known assistant-process liveness now determines stop completion.

The review did not assess encrypted Pen content or physical devices: the implementer supplied Pen checks and responsive browser screenshots, without claiming real-device tests. Already downloaded local copies remain; trash does not promise retrospective withdrawal. A retained Minor is that a deleted legacy work URL still shows a load error and retries; the sidebar/trash provides recovery. Lists omit deleted items and the backend denies their reads/writes.

## Evidence and API

The historical full suite passed 234/234 with zero failures/skips in 257.7 s; build, five management browser groups, two multi-window/slow-index groups, seven conversation review cases, four unified flows/nine edge cases and five human-collaboration/public-log cases passed. Legacy smoke/team-chat desktop/mobile checks used isolated local fixtures without real-model calls.

The synthetic thousand-member/ten-thousand-event browser measured seek P95 32.6 ms and frame-gap P95 16.7 ms, on Chromium 159/Windows 11/i5-9300H/1440×1000/DPR 1 without throttling. This characterizes the fixture only. Older fixture servers gained the read-only workspace-version contract without weakening existing assertions; early failures remain in local reports.

`POST /api/workspace/items/:kind/:id/{rename|delete|restore}` uses persisted `clientId`, with `title` for rename and target `deletionId` for restore. `GET /api/workspace/trash` and `/api/workspace/version` are read-only. Metadata and stop-evidence tables are added incrementally without rewriting tasks, events or files.

Original-entry acceptance blocked all non-GET/HEAD requests before navigation. It never tested deletion/restoration/rename on real conversations. The original main directory was fast-forwarded to `7d13596`, rebuilt and restarted on 4367 with its existing environment/data. Capability checks reported ready `deepseek-v4-flash`/`sdk-minimal`. Database integrity was `ok`; 20 work records, one conversation, two messages, eight original table digests, two untracked user-file digests and environment-file size/mtime matched. Environment contents were not read.

Read-only original-entry management/unified checks passed with zero attempted writes or page errors, covering canceled confirmations, trash, titles, description sizing/scrolling, single-row navigation, mobile menu, original conversation, all eight views, logs and compatible replay links. Private evidence/backups with SHA-256 indexes remain under `data/qa/workspace-management-validation/` and `data/qa/workspace-management-delivery/`; historical counts are not the current suite total.
