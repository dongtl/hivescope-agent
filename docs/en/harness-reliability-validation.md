#> Scope clarification: this document's complex task was a separate QA conversation, not the user's later-inspected original failed execution. See [original-task validation](original-task-validation.md) for that recovery and complete rerun.

 Harness permissions, swarm collaboration and work settlement

[简体中文](../harness-reliability-validation.md) · [Documentation](../README.md)

Validated on 2026-12-06. These repairs affect HiveScope integration, handoff and work state. The installed official SDK/runtime remains 0.2.2rc2, using the official `sdk` composition and `/permission <preset>`. Installed package files were not patched. Native tools, files, shell, jobs and subagents remain available.

## Repaired behavior

| Problem | Result |
| --- | --- |
| Full access still required a hidden command setting on existing connections | An exact confirmed native permission receipt supplies effective command access to projects owned by the current conversation. Downgrades, revocation and borrowed-project bounds still apply. Original-directory writeback keeps its separate review. |
| The main assistant implemented work instead of handing off | Committed work registration and revision return execution to workers. HiveScope MCP contracts expose complete arguments. Native child lifecycle retains parent identities and stop evidence. |
| Dependent teams could not consume verified outputs | Explicit sibling dependencies under one coordinator grant only exact independently verified artifact versions returned to that coordinator. Raw sources, private chats and unverified candidates remain isolated. Existing peer request/share mechanisms remain available. |
| Failed or completed work kept showing as running | No-progress failure settles as needs attention with its reason, while independent runnable branches can continue. Resume/recovery cannot turn completed or cancelled work into phantom running work. Uncertain effects require reconciliation. |
| Long turns and idle worker restoration were fragile | Actually owned workers renew their leases. The integration no longer adds a default whole-turn deadline or output cap; explicit limits still apply. Official session restoration retains ownership receipts, while execution still requires an actual task grant. |

Ordinary conversation remains the entry point. Chat, hive view, team communication, materials, diagnostics, logs and replay remain connected. Full access does not answer business questions, add OCR to scanned documents, or bypass delivery acceptance; each retains its own evidence and workflow.

## Verification

| Layer | Evidence and limits |
| --- | --- |
| Regression tests | `npm test`: 548/548, zero failures. Permission receipts, approvals/questions, native lifecycle, dependency isolation, leases, failed-work settlement, recovery and delivery versions are covered. |
| Official capability gates | All six real-provider gates passed after the application tool contract changed. The successful probe used 16 requests; another incomplete 16-request probe is retained. Normal startup uses the genuine capability report, without injected readiness. |
| Installed distribution | All 26 checked non-pycache files retained fingerprint `0bff6202a1e222d53d1599836ada3ac56dd3d1c7f58493149443de04c839b81b`. |
| Browser flows | All 18 isolated flows, plus actual-record checks for visible failure settlement, hive view, real team replies, logs and read-only replay. |
| Build/release | TypeScript/Vite build and source-only release checks passed. Credentials, private data, runtime databases and raw QA evidence remain excluded from the sanitized source package. |

## Actual complex task

The original synthetic order fixture and pinned acceptance files ran through the same conversation and execution, using the locally configured real `deepseek-v4-flash` provider.

- Four teams completed data, web and integration work; all seven business/communication tasks settled. Two substantive team replies were triggered by human handoff questions, not presented as spontaneous group conversation.
- 5,000 valid orders and 4,500 paid orders produced net revenue of 543,750 yuan. Original input and acceptance bytes were unchanged.
- A mid-execution revision changed refund attribution from the order month to the actual refund month. All five verified v1 outputs were retained. V2 preserved the January 2027 refund-only month, with net revenue of −500 yuan, and explained reconciliation differences between rule versions.
- Delivery includes a local Python standard-library server, plain web assets, both output versions, README, Chinese audit report and a test record backed by actual command receipts.
- The exact verified tree passed all five unchanged independent Node checks, including calculations against a different small dataset. A native Node copy crash occurred on a non-ASCII path on this Windows host; independent checks therefore used an ASCII temporary directory containing identical bytes. The actual app still runs in the original project directory.
- Real browser checks exercised full-ledger metrics, month/category filters, cross-year negative revenue and CSV download. Home/March 2026 exports 167 valid orders, including 42 legal cancelled orders, rather than incorrectly dropping every non-paid order.
- A responsive overflow in the first delivery was repaired through explicit human feedback and a committed revision of the same root task. Original acceptance and historical deliveries were retained. Final 390/768/1440 viewports have no page overflow and show the actual v2 rule. Exactly one notice exists per delivered version; both historical notices are preserved.
- Real pause/resume, completed-state recovery without model reruns and the original failure's needs-attention state were independently checked.

The durable ledger contains 395 request admissions, including failed attempts and 32 capability-probe requests. The initial 300-request guard was explicitly extended to 400 at 290 admissions, retaining all history. This measures admissions, not billing, tokens or throughput. The scenario required actual bug fixes, human feedback and continuation; it does not establish first-attempt unattended success, thousands of concurrent real models, or tenant isolation.

## Reproduction

```powershell
npm test
npm run build
npm run test:ui
npm run check:release -- --source-only
```

Set `HIVE_HARNESS_PYTHON` to the environment containing the official Harness and PDF dependencies, and install matching Playwright Chromium. Real provider gates use `npm run verify:harness`; the paid complex scenario requires explicit `node tests/order-audit-live.mjs --live`, with `--resume` to retain an existing attempt. Its durable admission ledger, immutable source manifest, failed attempts and installed-package fingerprints survive continuation. The request bound stops admission; corrupt journals are not silently replaced. Ordinary tests do not invoke a paid provider.

Private evidence remains under `data/qa/harness-reliability/`: `order-live/state.json`, the durable request ledger, exact delivery trees, independent test logs and browser screenshots. Release rules exclude it rather than publishing user conversations or credentials.
