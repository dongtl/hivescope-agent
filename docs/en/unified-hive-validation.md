# Unified hive validation

[Latest permission, collaboration and complex-task validation](harness-reliability-validation.md)

[简体中文](../unified-hive-validation.md)

Validation date: 2026-12-06. Tests use isolated data and headless Playwright, with no computer control or recovery/cancellation/replay of the user's existing tasks.

| Layer | Evidence and limits |
| --- | --- |
| Persistent protocol tests | Work selection, scoped human actions, native approvals, version grants, exact recipients and quotations, candidate lineage, uncertain effects, stop/recovery and delivery deduplication. Final source: 502/502 passed; build and source-release checks passed. |
| Browser flows | 18 original and unified flows; both locales, 1440/1024/390 widths and short windows, independent scrolling, keyboard resizing, original logs/replay and sources/outputs. |
| Layout scale fixture | 58 teams, 1,024 identities, over 10,000 events and 37 explicitly simulated observed model requests; zero real model calls. Frame-gap P95 was about 16.7 ms. This is neither an endurance nor thousand-request throughput result. |
| Real provider integration | Installed official SDK/runtime; two explicitly human-directed teams with a dependency, actual CSV reading, a checked intermediate output and fixed-version consumption before final publication. Continued chat, an actual group reply, cancellation after a real provider request began, stop reconciliation and restart deduplication. Total: 14 requests under a cumulative hard limit of 16. |

The three CSV values were 2.5, 3.5 and -1. The independent checker confirmed count=3 and sum=5. Actual outputs were numeric-check.json, summary.json and report.md. The CSV checker verifies agreed numerical fields, not every semantic claim in the prose. One delivery notification survived restart without duplication; the group reply and confirmed stop retained their original receipts.

Failed validation attempts are retained. An initial test incorrectly treated a queued turn as settled and consumed zero provider requests. The next attempt completed the work but incorrectly rejected a legal extra JSON field, column, after 12 requests. The assertion was corrected to the original numerical contract. Validation continued from the same database with only two more requests, without rerunning completed work or resetting the cumulative budget.

The isolated integration injects readiness to separate provider integration from capability-gate tests. It does not replace the native adapter, official tool inventory, permissions or context manager, update the production capability report, or claim all production provider gates were recertified. Installed SDK/runtime versions were 0.2.2rc2; installed-source fingerprints are compared separately. Official packages were not modified.

```powershell
npm test
npm run build
npm run test:ui
npm run check:release
```

On Windows, HIVE_HARNESS_PYTHON can select the existing interpreter with Harness and PDF dependencies. Playwright requires an installed browser. These commands do not spend real-model quota. Provider validation requires explicitly running tests/unified-provider-live.mjs --live and programmatic loading of locally configured credentials; never put keys into logs or command arguments.

The product remains a single-machine SQLite writer. This run does not establish multi-host availability, long-duration endurance or thousand-way real-model concurrency. Existing limits around built-in OCR, web search and multiple Harness providers remain.

## Fixes following the independent review

The read-only branch review identified four Important issues. Each was reproduced through actual protocol or browser tests before fixing: cancelled queued replies must not dispatch; replay must not retain future single-file or comparison previews; historical human-action counts must use their recorded cut and disclose cross-stream coverage; consecutive pre-start ownership losses must each be inspected within the existing bounded recovery policy.

The thousand-task simulation initially missed its existing 270-second delivery deadline. CPU analysis found repeated draft enumeration of already-published candidates and unnecessary provisional grants on normal publication. The unchanged thousand-task restart case passed in about 96 seconds after correction; no deadline was increased. Draft context retains its original 40-item preview budget. Explicit versioned draft access remains available and published outputs retain their artifact grants.

The original extensible MCP wire contract is retained, with coordinator parameter guidance in task instructions. Actual MCP forwarding tests cover addressed quotations and provisional inputs, and the installed production tool-policy fingerprint matches. No production capability report or official package was rewritten.

Final checks include 502 Node tests, 18 isolated browser flows, TypeScript/Vite build and source-release checks. All 26 installed SDK/runtime files retained their pre-validation fingerprint. Vite still emits its existing main-bundle-over-500-kB advisory; the build passes.

The original entry was updated after backup and checked read-only: the model is ready, both existing execution heads and all original task states are unchanged, and group chat, logs, outputs, permissions and 1440/1024/390 layouts work without browser write requests. Admission observation now lives outside the policy transport, whose original bytes were restored; the existing capability report was not rewritten.

Two visual refinements remain: dense handoff labels between the same teams can overlap, and very long idle periods still display seconds. Original events, logs and replay remain intact.
