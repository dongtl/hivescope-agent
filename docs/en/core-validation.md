# Collaboration core validation

[简体中文](../core-validation.md) · [Documentation](../README.md)

Historical results from 2026-12-02 were developed in an isolated worktree/QA directory. Existing V1 data was never the fault-injection target. Private reports live under ignored `data/qa/core/<runId>` and exclude credentials/raw prompts.

| Area | Evidence and boundary |
| --- | --- |
| Transactions | One SQLite connection commits entities, events and command receipts; old paused work migrates and completes |
| Model integration | Six M0 live DeepSeek gates; six initial M1 real tasks passed using 114 provider requests |
| Hierarchy/sharing | Developer-defined root→lead→child plus an independent branch; receipt/version-bound sharing excludes private chat |
| Delivery | Actual candidate→content-addressed blob→independent check→lease/input-version transaction; file conflicts create merge work |
| Recovery | Real native SDK with fixed local replies: original session restore, lost-session replacement and unknown effects handled separately |
| Scale | 1000 tasks write/check/publish and survive database reopening in 175589 ms; fake model and two reused members, not 1000 concurrent calls |

Use `npm run verify:core -- --live --case code --max-model-calls 48` or `--case data`. Without `--live` or `--simulate`, the result is `not_run`, never an implicit simulation. `--workers 1` limits model slots while retaining four logical members; `--single-agent --workers 1` is the actual one-member control. Model/tool/final acceptance/request caps match. Each run gets a new QA directory and records requests, duration, artifact hashes, peaks and failures. Unknown prices do not produce invented costs.

All initial runs used `deepseek-v4-flash`, SDK/runtime 0.2.2rc 2, scoped `sdk-minimal`, with 48-request caps:

| Scenario | Members / slots | Requests | Duration ms | Run ID |
| --- | --- | --- | --- | --- |
| Code, hierarchy | 4 / 2 | 25 | 65859 | `2026-12-02T11-59-56.483Z-b23b424d` |
| CSV, hierarchy | 4 / 2 | 29 | 61529 | `2026-12-02T12-12-44.040Z-7448de76` |
| Code, serial hierarchy | 4 / 1 | 22 | 41838 | `2026-12-02T12-16-17.291Z-fac9ee09` |
| CSV, serial hierarchy | 4 / 1 | 25 | 57262 | `2026-12-02T12-18-32.294Z-2fdd6bed` |
| Code, single agent | 1 / 1 | 5 | 12556 | `2026-12-02T12-31-51.970Z-7730e347` |
| CSV, single agent | 1 / 1 | 8 | 14434 | `2026-12-02T12-36-18.157Z-2a84a5cd` |

All published artifacts passed independent acceptance, unique publication and restart consistency. Hierarchy cases also checked partial pause, versioned sharing, private-history isolation and resource release. Both single-agent cases corrected one genuine validation rejection. Swarm runs took longer: organization/sharing/handoff costs exceeded benefits on these small tasks. Different calls/model behavior prevent a general speedup conclusion. HTTP interval overlaps lacked member ownership and cannot prove cross-member parallelism.

These fixtures deliberately fixed assignments/fault steps to exercise mechanisms; they do not prove optimal autonomous organization. M2 separately checks natural-chat organization.

## Post-review live reruns, including failures

Each rerun retained a 48-request cap:

| Rerun | Outcome | Requests / ms | Run ID |
| --- | --- | --- | --- |
| Code | All checks pass, four workers | 22 / 49093 | `2026-12-02T14-24-25.510Z-e896b6f1` |
| CSV 1 | Budget exhausted; partial sharing wrongly demanded every upstream output, causing negotiation | 48 / 182338 | `2026-12-02T14-25-58.558Z-f26f5959` |
| CSV 2 | Three tasks completed, root blocked; version-blind dedup repeatedly rejected old input | 32 / 121345 | `2026-12-02T14-55-07.242Z-d6cde788` |
| CSV 3 | Pass after fixes, four workers | 23 / 47067 | `2026-12-02T15-34-37.621Z-ab779186` |

All online attempts together used **239 real requests**, including failures. Both integration bugs gained deterministic regressions. The historical final suite passed 168/168 Node tests without skips and 7/7 Python checks. See the public [audit summary](audits.md).

Scale failures are retained too. An initial full-database JSON reload was stopped after CPU profiling. Two eager-draft/material-cache thousand-task runs timed out at 276821 ms and 277439 ms. Immutable committed snapshots, entity copy-on-write, lazy material catalogs and bounded context then passed. This is local-core capacity evidence, not multi-machine/high-availability/thousand-way inference evidence.

## Safety and state semantics

CoreStore's database is authoritative; only committed immutable snapshots are cached. Runtime drafts use copy-on-write; failed transactions do not change caches. Native input logs are execution receipts, not another task board.

This version targets trusted local workspaces. Scoped tools restrict material/command access and developers register independent checkers. Candidate Node code is not OS-sandboxed. Unknown tool results remain for reconciliation instead of being retried as if harmless. Native recovery checks registered process identity; it does not kill historical PIDs blindly.

Human acceptance binds candidate content and input versions. Once workers have stopped and a candidate still matches the current attempt, a short review lease authorizes only explicit review submission; it does not reopen worker tools.
