# Unified workbench

[简体中文](../unified-workbench.md) · [Documentation](../README.md)

The 2026-12-03 correction unified the application shell, work history and inspection navigation. No old/new-version selection is required; the homepage remains chat.

## User journey

Discuss, add sources and request a deliverable in a new conversation. Registered work adds a selector and task/log/replay shortcuts. Conversation and inspector can sit side by side or use the expanded area; on mobile expand from the header, then collapse/close to return to input.

Eight views: live collaboration, team chat, tasks, members, collaboration requests, sources/outputs, logs/diagnostics and replay. Tasks expose dependencies, versions, owners, blockers and acceptance contracts. Members retain exit identity/reason. Requests retain actual responses and human answers.

Logs use the existing sanitized public events. Search types, related IDs and reasons; inspect details and export filtered JSON. Replay links open the same event sequence. Historical mutation controls are disabled while main chat still discusses current work. Older executions without reconstructable entity changes show real current snapshots and available logs, not fabricated history.

The work selector chooses only the inspected work. The composer separately chooses the message target. With multiple works and no target, the assistant clarifies rather than changing an arbitrary work item.

## History and compatibility

Work history indexes both real execution kinds read-only. New work links its conversation; historical work reuses visualization, chat, controls, details, logs, delivery and replay inside one shell. One coordinator preserves each kind's original write protocol; old runs are not rewritten into fabricated complete conversations.

Old `run`, `view=legacy` and replay hashes map to one workbench. There is no second sidebar, version footer or Create run form. IDs, status, creation time, events and downloads remain facts.

`GET /api/workspace/works` returns `{works:[{kind,id,conversationId?,title,goal,status,createdAt,updatedAt,mode?}]}`. Kind is internal routing. Reading history creates no conversation/work/model call.

## Verification and limits

API/browser coverage includes the index, old links, all views, search/details/replay, multiple works, forward/back, refresh, empty lists, reconnect and 3 viewports. Existing conversations still test upload retry, controls and exact bytes of new/historical downloads. Replay and compatibility retain original business assertions.

This UI stage added no remote model verification; execution relies on previous six-gate native capability and task reports. Fixture teams are created through actual Runtime commands, not evidence of autonomous model organization. Recorded model/tool turns are not estimates of HTTP concurrency, tokens or price.

See [review decisions](unified-workbench-review.md). Eight-second slow indexing, foreign work links, separate inspection/message targets, historical read-only controls, nested log relationships, persistent replay and mobile member details each have regressions that failed before fixes.

Historical final branch regression: Node 222/222, no skips, 271.4 s; build passed. Four unified flows, 9 boundary groups, 7 existing conversation-review cases, 5 public-event/human-collaboration cases and 2 historical browser flows passed. Historical smoke delivered 8 modules; group flow delivered 5 tasks; desktop/mobile/page-error checks passed.

The 1, 000-logical-member/10, 000-event browser fixture measured seek P95=32.6 ms and frame-gap P95=16.8 ms on Windows 11 build 26200, i5-9300H, Chromium 159, 1440×1000/DPR1, no CPU throttling. This is simulated UI evidence, not 1, 000 live model calls.

Original main was built/restarted on 4367 with the same data/configuration; model remained ready. A consistent backup had integrity `ok`; all 20 run IDs/statuses/times, the original conversation/messages, config and 2 uncommitted-file hashes were preserved.

Deployed acceptance blocked non-GET/HEAD API calls before navigation: passed, 0 writes attempted, 0 page errors. It checked chat/mobile input, history, 8 views, logs/replay, old-link cursor and persisted chat without model calls/new work. Private reports: `data/qa/unified-integration/deployed/` and sibling `preservation.json`.

Passing/failing logs were copied with verified hashes into private `evidence/`, retaining earlier selector/media-query/review failures. Pen prototypes and actual 4367 desktop/mobile previews existed locally. Headless-browser screenshots passed; Pen's built-in capture timed out and was not claimed successful. Historical design assets are excluded from the clean source release while provenance is unresolved.
