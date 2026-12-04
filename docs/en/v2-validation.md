# V2 workbench validation

[简体中文](../v2-validation.md) · [Documentation](../README.md)

Historical final acceptance, 2026-12-03: C1–C4, one independent review/fix pass and comprehensive acceptance completed. Node 221/221, Python 7/7, build, three browser flows, isolated V1 recovery and a real-model workflow passed. Failures and limits below remain part of the record.

## Coverage and replay

API cases check chat/upload without execution, multiple works, idempotent retries, no guessed control targets, native continuity, private/broadcast team history, real team replies during pause, stale capability denial, canceled uploads/reservations, immutable originals, cross-chat revision denial and domain-receipt reconciliation of unknown assistant operations.

Original uploaded tests run in real Node checker processes; replaced/undeclared tests cannot gain acceptance. Model credentials are cleared, but processes are not OS-sandboxed. Isolated browser adapters exercise real HTTP/storage/receipts/control, not real-model success. Layout checks cover 1440×1000, 1280×800 and 390×844; private screenshots live under `data/qa/v2-ui/`.

The synthetic replay fixture has 1000 logical members/10000 events, no live model. Chromium 159.0.8154.6, Windows 11 build 26200, i5-9300H, 1440×1000/DPR 1, no CPU throttling:

| Metric | Initial | Optimized task acceptance | Target |
| --- | --- | --- | --- |
| Random seek P95 | 364.1 ms, failed | 32.7 ms | ≤250 ms |
| Playback frame-gap P95 | 16.8 ms | 16.7 ms | ≤32 ms |

Initial 500-event reduction took 223–258 ms because each event copied the whole member table. Batch copy-on-write retains 500-event checkpoints and is compared with single-event reduction, including deletion/re-add/activity changes. Browser checks cover 120 detailed members, selectable exceptions, a 140-row event window, SSE gaps/reconnect, fixed historical cursor, URL restore and reduced motion. This is local fixture evidence, not a universal 60 FPS guarantee.

## Actual model workflow and retained failures

`node scripts/verify-v2.mjs --live --max-model-calls 64` runs unit/build/chat/swarm/review browser checks, isolated V1 restart and actual workbench work. The live sequence discusses first, uploads four code/test files, starts work, partially pauses, revises naturally, chats with a team and during work, publishes code, starts CSV work, checks originals and restarts/replays. Models form their organization without prebuilt teams. A capped relay records request digests/tool inventories/status/timing, not keys or bodies. Without `--live`, the result is `not_run`.

Controlled M1 structure experiments stay in [core validation](core-validation.md); they are not relabeled as natural organization.

| Round, UTC folder suffix | Node result | Outcome/investigation | Provider calls |
| --- | --- | --- | --- |
| 02:48:45 / 51c79c6e | 199/200 | Old SDK tasks completed but run failed; missing diagnostics added; isolated pass, cause unknown | 0 |
| 02:56:47 / 2c25a784 | 200/201 | Tool PID remained after native interruption; strict assertion retained; isolated pass, intermittent cause unknown | 0 |
| 03:07:51 / bf 14922b | 200/201 | 932/1000 tasks before original 270 s deadline; profiling found full scope parsing; indexed ownership passed in 116.7 s without deadline change | 0 |
| 03:22:01 / 740263a5 | 203/204 | Old Harness process exited without assertion details; TAP retained; combined native/scale rerun 2/2; cause unknown | 0 |
| 03:37:24 / 46c8971f | 206/206 | Build/browser/V1 pass; native session open failed before any provider request | 0 |
| 04:04:35 / c273f7e5 | 207/207, 197.3 s | Build/browser/V1/live passed | 32 |

A local fixed-response probe reproduced native initialization sensitivity: 154-character app-data path failed; 109/149 succeeded; 209 also hit SQLite backup failure. The validator moved native state to a short isolated directory while keeping reports. This probe is not real-model success.

The first live workbench round at `03-52-19.437Z-6f6c5546` used 25 real calls without exhausting budget. Discussion/pause/revision/team replies/chat passed, but repair candidates were `unverified`: selected checks were not converted into a formal revision acceptance contract. A regression failed first, then passed; 28 related tests passed. CSV/restart remained `not_run` in that failed round.

The second at `04-02-38.299Z-03aa789b` passed 10/10 using 30 calls below its 39-call cap. Together they used 55 calls including failure. Model `deepseek-v4-flash`, SDK/runtime 0.2.2rc 2, `sdk-minimal`, policy digest `fb8aeac91df89ed3c9b61d693763a5ec9d3bafedb49d222088c1ea0db949904d`. Repaired `pricing.cjs`, `labels.cjs` and repair notes passed original unchanged Node tests; CSV `summary.json`/`report.md` passed count 4/sum 40. Five original SHA-256 values stayed fixed; both works/attachments/events survived restart. Each work had only one queen/root team, plus one code-chat task: not autonomous multi-team evidence.

The 04:04:35 comprehensive live child `04-08-31.731Z-083cf31e` again passed 10/10 with 32 calls, bringing M2 to 87 including failure. Browser seek/frame P95 were 34.7/16.7 ms. V1 resumed unfinished work from seq 41 through seq 103; desktop/mobile legacy smoke and 7/7 Python checks passed.

## Independent review and one fix pass

Read-only review covered `7043d36..71def93`, without credentials/native profiles/provider calls. Publication/download versions and default message targets were blockers; twelve further issues required fixes:

- Version regressions and actual byte-checked downloads cover initial/historical/republished artifacts. Invalidated artifacts leave the current published list.
- Browsing work is distinct from targeting messages. Untargeted pause changes no execution; explicit selection affects only that work.
- Team-chat tools deny delegation/domain mutation. Failed chat does not block business acceptance; retry preserves message/task identity.
- File-only messages preserve empty original text. Unknown operations block queued turns; cached control receipts produce real status; delayed retries retain new drafts.
- Attachment-only revision resolves a unique business root or asks for a branch. Tests match exact selected inputs; chat tasks do not reset.
- Old live snapshots remain complete; partial deltas do not replace them. Failed gap fills retry even without new events; SSE honors cursors.
- Keyboard users can locate the thousandth waiting-human task. Bound answers settle the question; execution-level answers hit real APIs. Answer mode closes even when the subsequent model reply fails.
- Raw checker output, absolute host paths and arbitrary assertion values stay out of public snapshots/replay. Public receipts keep status/safe codes/contracted numerical metrics.

Targeted backend 43/43, seven conversation and five scenario browser regressions passed, including viewport/hit checks. [Implementation decisions](m2-decisions.md) retain tradeoffs.

The post-fix comprehensive `04-39-02.806Z-d7510951` failed before live work at 220/221: a legacy local-process delivery exceeded its unchanged 18 s deadline. It passed alone in 2.1 s; cause remains unknown. Test files now serialize while each scenario retains internal concurrency/fault/resource assertions. No V1 production rewrite or deadline relaxation was used to explain away the failure.

## Final post-fix acceptance

`04-43-42.086Z-a290b991` reported `passed=true`: Node 221/221 without skips in 236.5 s; Python 7/7 in 1.243 s; build/three browser flows; V1 seq 41→103 recovery and desktop/mobile smoke; actual native model workflow 10/10 with 46/64 calls. Original five material hashes matched. All five accepted files downloaded through the public endpoint with matching published digests. Current code version 3 includes revision invalidation records, not missing originals. Supplementary browser acceptance after backend validation passed seven conversation/five scenario cases and seek/frame P95 33.8/16.7 ms without overwriting the comprehensive report.

The final live child `04-48-20.874Z-948c923e` formed two code teams/two logical members/four tasks including team Q&A. The model created one child implementation/review team. Queen/child lead emitted five/two native turn signals. The same child lead handled implementation and review sequentially: this is not two independent reviewers. The queen published; three business tasks used original workspace tests. CSV remained one queen/team.

M2 consumed **133 actual provider requests**: 25 failed + 30 passed + 32 pre-review comprehensive + 46 final comprehensive. M1 usage is separate. Fourteen review issues were handled in one regression-first fix phase with a green full suite, without another independent review. Deferred minors: repair-note semantics/explicit CSV verifier identity lack extra mandatory assertions; embedded demo timeout may exit zero. Demo exit status is not a framework delivery receipt.

## Current limits

Single-machine/single-writer SQLite; no distributed scheduling/high availability. Synthetic thousands do not establish thousand-way inference. Earlier small single-agent controls were faster; no universal speedup is claimed. Web search, arbitrary remote tools, multiple providers and long endurance remain unfinished. Text/code/CSV and later PDF extraction are available; OCR and broader complex formats remain incomplete. Numerical CSV/original Node-test acceptance is not arbitrary business completeness.

Old V2 logs without deltas show current organization only in live mode; history is not fabricated. Reduced motion removes travel/pulsing/flow while keeping status, direction, events and controls accessible. Private raw reports remain under `data/qa/`; this source export contains the summary and reproducible tooling, not private records.
