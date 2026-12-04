# Unified workbench review and decisions

[简体中文](../unified-workbench-review.md) · [Documentation](../README.md)

One independent project-only, credential-free source review examined `a7dc6ba..fad961e` on 2026-12-03. The reviewer ran neither service nor model; the implementer performed validation.

It reported 0 Critical, 6 Important and 3 Minor findings. All were checked/fixed in one pass. The 3 Minors were elevated to Important based on actual product effect: missed blocked logs, offscreen mobile details and an invalid inherited-pause resume control.

| Finding | Correction | Regression |
| --- | --- | --- |
| Foreign conversation/execution link allowed control of other work | Mount only after ownership check; clear mismatched route and show notice | Empty conversation plus foreign execution mounts nothing and removes bad parameters |
| Message target changed inspected work/cursor | Separate targeting from inspection; clear only the appropriate cursor on inspection change | Target B while inspecting A's historical event without leaving A |
| Replay/history navigation implicitly restored live controls | Pin a real cursor/read-only state; historical compatibility reconstructs scene until explicit live return | New/old replay, tabs, explicit return and task control |
| Seven-second polling continually invalidated an eight-second index response | Coalesce inflight index requests; manual refresh reuses one request | Successful slow response crosses a poll and manual refresh without duplicate requests |
| Logs omitted nested targets/changed identities | Extract target/taskIds/publicChanges relationships; share ID/name indexing and details | Pause receipt, request creation, member join and team-name search |
| Changing dense-replay persist function stalled URL updates | Stable callback; skip duplicate URL writes |80 ms event intervals at 4× speed continue saving cursor |
| Blocked events without error codes missed exception filtering | Include public state/status/outcome | `task.turn_settled` blocked without an error field |
| Mobile selected member details remained screens away | Scroll actual selected details into view |41 members, 390 px viewport |
| Parent pause exposed ineffective child resume | Distinguish exact-target vs inherited settled receipts | Whole-work pause yields disabled “Paused by parent” child control |

`tests/unified-review-browser.mjs` observed failures then passed all 9 groups; logs remain under `data/qa/unified-review/`. Initial dense replay timing was too short to prove sustained updates, so the fixture added explicit intervals and checked the URL past sequence 70; it failed before correction. There was no second reviewer or weaker production requirement.

Three matters left to the implementer were ruled explicitly: full tests/original-entry integration were actually run; index-per-execution long-term scale costs need separate measurement; old-browser `@scope` support was outside this stage. Chromium 159 was used; untested browsers were not claimed supported.
