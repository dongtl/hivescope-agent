# Single-machine scale validation

[简体中文](../performance.md) · [Documentation](../README.md)

Historical run: 2026-12-02, Windows, eight logical processors, 16 GB RAM, Node 24. The real-model path used DeepSeek Harness with `deepseek-v4-flash` and generated feedback-analysis materials.

| Measurement | Thousand-task scheduling | Real-model collaboration |
| --- | --- | --- |
| Business tasks | 1000 | 64 |
| Tasks including planning/summary | 1002 | 66 |
| Teams | 136: eight parents, 128 squads | 16: eight parents, eight squads |
| Execution | Local rule fixture | deepseek-v4-flash |
| Run executor peak | 16 | 8 |
| Global executor peak | 16 | 16 |
| Model concurrency peak | 0 | 8 |
| Completed fault injections | 5 | 2 |
| Reassignments | 5 | 2 |
| Duplicate/missing deliveries | 0 / 0 | 0 / 0 |
| Events | 10615 | 964 |
| Duration | 88.6 s | 114.3 s |
| Snapshot API P95 | 739 ms | 659 ms |
| Model execution P95, including SDK | — | 7.1 s |

Both runs shared 16 Node executors and eight model slots. Snapshot observations were spaced 250 ms apart and include transfer/JSON parsing. JSON memory metrics cover the scheduler process only. The model run recorded 68 execution admissions and 66 results. Every task was matched to a model completion, including 64 business deliveries, queen review and final summary. Interrupted attempts were reassigned; task/attempt ownership guarded submissions.

Historical local run IDs are `4d049924-aa22-4882-b417-120089d5103e` for the model run (replay events 219/235 for handoff/recovery) and `4c799120-7d9c-48b2-874a-526f1e90a45e` for the thousand-task run. Fresh installations do not contain these records.

## Interface observations

- Loading 10615 events, 1002 tasks and 136 teams took about 783 ms.
- The hierarchy displays up to nine nodes per screen, with department expansion and squad pagination.
- Tasks/events use 100-row pages; pagination and search passed.
- One headless Edge replay sample averaged about 46 FPS with a 33.5 ms frame-gap P95.
- Paused frames matched event links; a 390 px viewport passed; browser script errors were zero.

Historical screenshot files are excluded from the public export because their provenance has not been established. Current fixture images in the README illustrate the interface and do not substantiate these historical measurements.

## Changes in that round

Workers retain identity while idle Node executors can serve different members/runs. Each attempt has an isolated directory and Harness session. Model execution and free chat share a cancellable concurrency queue. Backlogged runs reserve slots and may borrow unused budget.

Tasks, teams and members persist incrementally in the same SQLite transaction as events; old whole-snapshot records remain readable. SSE resumes by event sequence and waits for network backpressure. The model reviews proposed assignments while the scheduler retains original tasks/dependencies and generates one final summary. Tick labels, formatters and timeline nodes are cached; playback updates the URL less often, while pause retains an exact link.

The initial mixed load took 163.8 s with 1125 ms snapshot P95; the final observation was 88.6 s/739 ms. Task counts and concurrency limits matched, but rule intervals were 80 ms versus 120 ms. This comparison locates local bottlenecks rather than establishing a universal speedup.

## Reproduction and limits

That round passed 17 tests for thousand-task scheduling, nested teams, five failures, pause/restart, channel context visibility, executor reuse, shared budgets, old snapshots, rollback, SSE and SDK protocol. Automated SDK tests used fixed local replies; the separate 64-task run supplied real-model evidence.

```powershell
npm test
npm run build
npm run benchmark -- --mode local --tasks 1000 --teams 128 --capacity 256 --faults 5
npm run benchmark -- --mode harness --tasks 64 --teams 8 --capacity 64 --faults 2
```

The Harness command consumes your model quota. `tests/scale-browser.mjs` accepts `HIVE_PLAYWRIGHT`, `HIVE_BROWSER` and `HIVE_SCALE_RUN`. Historical raw results remain in local `data/benchmarks/<run-id>.json`, `data/qa/scale-browser.json` and a pre-migration SQLite backup, not the release archive.

This is single-machine execution with eight observed concurrent model calls. Cross-machine execution remains future work. Systematic content-quality evaluation needs independent datasets and criteria.
