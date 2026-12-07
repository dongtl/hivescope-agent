# Original-task conversation, swarm and delivery validation

[简体中文](../original-task-validation.md) · [Documentation](../README.md)

Validated on 2026-12-07 against the user's actual original conversation, execution, root task and five inputs. No replacement QA conversation was used. The earlier [reliability validation](harness-reliability-validation.md) covered a separate QA case and did not prove recovery of this original task.

## Repairs and boundaries

- Original-message retries resolve durable registration and the same-conversation trigger before another native turn. Only confirmed-stopped failed work with settled effects can resume. Explicit pauses, cancellation, human questions and unrelated branches remain intact.
- Committed start, revise and resume yield execution to workers; ordinary chat remains available. Selecting existing work prevents an accidental second execution through the start tool.
- Omitted dependencyIds/writeHints normalize to empty arrays. Acceptance, capabilities and authority remain explicit. Downstream work receives exact independently verified dependency versions.
- Uploaded checks inspect the actual connected project. Helpers/configuration can be pinned like tests and cannot be changed or deleted by candidates. Conflicting source paths fail visibly.
- Main-chat follow-ups can read version-pinned verified outputs. Async reads and already-open streams recheck revocation.
- Late terminal receipts can settle stale pending-effect pointers only with positive native-stop evidence and the corresponding terminal receipts. Missing/unknown evidence still blocks. Failure history remains.
- Narrow-screen sidebar dismissal now uses a reachable hit area. Chat, hive scene, team chat, tasks, members, requests, files, logs and replay remain available.

All changes are in HiveScope. The official SDK/runtime remains 0.2.2rc2 with official permission presets, approvals and session restoration. Installed packages and native tool inventory were not modified.

## Actual original-task outcome

| Evidence | Result |
| --- | --- |
| Work identity | One original execution remains attached to the original conversation. Existing failures, source inputs and v1 results remain. |
| Real delegation | Four teams completed four business tasks plus one coordination-response task. Data and UI ran in parallel; integration consumed verified dependencies; the root published after independent acceptance. |
| Peer communication | Integration asked the UI team to confirm changes, field contracts and viewport measurements. The UI team answered each point. Both actual native-agent receipts and the versioned peer request were checked. This is a real coordination exchange, not a claim of free-form group chat. |
| Program | The exact published tree was rematerialized as 28 files. Five cases across four fixed checker files passed, alongside all 19 unchanged original Python unit tests. |
| Data | 5,000 valid orders and net revenue 543,750 yuan. A different small dataset, anomaly provenance, filtering and both CSV exports were independently checked. Five inputs, two original test files and seven v1 CSV/JSON outputs retain their original bytes. |
| Viewports | Actual document/body widths were 390/390, 768/768 and 1440/1440, without page overflow or script errors. Only dashboard CSS changed; original HTML/JS bytes remain. |
| Delivery | Exactly one formal delivery appears in the original chat. The main assistant actually read the fixed-version output/v1/summary.json and reported correct totals with a source receipt. |
| Normal startup | After a normal restart the work remained completed, with no active native turn or unresolved effect. All nine original conversations remain. Eight actual work views and three window sizes were checked without writes. |
| Private working copy | After confirming the user had not edited the previous copy, only verified README, TEST_RESULTS and CSS were synchronized, with backups. The original input directory was not written. |

Checker logic remained unchanged. An existing Windows ASCII temporary-check directory used a local loader bridge to real installed Playwright. Final checks ran against the exact delivered tree under the normal project, independently of that bridge. Playwright is a verification dependency; the delivered application uses Python's standard library and native HTML/CSS/JS.

## Evidence and limits

All six actual capability gates passed with 14 admissions, without injected readiness. Fingerprints of 26 installed Harness files match before and after this run. All 18 isolated UI flows passed; the original task also received separate real-data/browser checks. The full npm test run passed 568/568 without failure or cancellation, plus 3/3 added communication-evidence checks. The thousand-task recovery simulation passed within its unchanged 300-second limit (283.4 seconds); this is not a thousand concurrent real models. TypeScript/Vite build and source-release checks passed.

This original-task continuation recorded 233 provider admissions, including failed integration/recovery attempts, 14 gate requests and follow-up reads. Earlier separate QA ledgers are excluded. At the initial 160-request bound it paused normally; the bound was explicitly recorded as increasing to 280 while retaining all 160 admissions, then continued verified branches. This is not a first-attempt unattended-success claim or a token, currency or large-concurrency benchmark.

One fresh read-only review found four issues, each repaired with focused regressions: unsafe descendant recovery, source collision, mutable checker support files and source-stream revocation. A late-receipt defect found in the actual continuation also retains its failure evidence and stop/terminal/missing-receipt tests. A test loader initially imported browser code into a heap-limited JSON parser worker; that failed run remains recorded and the loader was corrected before rerunning.

Normal checks: npm test, npm run build, npm run test:ui, npm run check:release. Original continuation additionally requires its private local preparation record and explicit node tests/original-order-live.mjs --live --resume. Missing original state is never fabricated. Raw evidence remains under data/qa/original-task-handoff-20261207/ and is excluded from source exports, including user data, runtime databases and credentials.
