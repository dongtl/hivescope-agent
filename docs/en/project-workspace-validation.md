# Project workspace validation

## Browser-window adaptation follow-up

The panel defaults to 42% of the actual available browser layout. Manual adjustments store a proportion and ignore old 540px preferences. The browser regression first reproduced unchanged pixel width, then checked 1536→1910→1440 resizing, sidebar-only changes, manual proportions, full-width mobile and desktop restoration. Another regression ensures all project tabs remain scroll-accessible in narrow panels.

Measured default panel widths were approximately 517px at viewport 1440, 715px at 1910 and 988px at 2560; viewport 390 uses full width. The embedded inspector fills its available pane. Twelve UI flows, eight source/locale checks and the build passed. This follow-up changes only HiveScope layout and documentation, with no Harness package, adapter, model-permission changes or live-model calls.

[简体中文](../project-workspace-validation.md) · [User guide](project-workspace.md)

Validation separates deterministic core tests, isolated browser fixtures, installed native SDK tests with a controlled provider, and explicit live-provider exercises. Generated fixtures do not establish live model quality. Results at one layer do not replace another.

## Repeatable checks

```powershell
npm test
npm run build
npm run check:release
python -m unittest discover -s tests/harness -p "test_*.py"
npx playwright install chromium
npm run test:ui
```

Choose a Python interpreter containing the project requirements. On Windows, `HIVE_HARNESS_PYTHON` selects the native Harness interpreter. Browser flows use isolated application data, not user directories.

Coverage includes project membership and atomic multi-stream commits, idempotency, evidence grants, decision confirmation/revision/withdrawal, private-channel isolation, actual participant replies, cross-work negotiation and transitive revocation, native context rebuilding, directory snapshot reuse, lifecycle, append-only cursors and historical byte stability. A thousand-member projection fixture does not start a thousand native processes.

UI flows cover project selection, an empty process panel, project-specific drafts, stale responses, cross-chat inspection without changing the send target, all eight existing inspectors, both languages at widths 1440/1024/390, and existing management, local-tool and file flows.

## Live-provider exercise

Configure a local key, validate the current native policy and tool definitions, then use the successful report for a bounded project exercise:

```powershell
npm run verify:harness -- --live --max-model-calls 16
$env:HIVE_CAPABILITY_REPORT = 'path/to/successful/report.json'
node scripts/verify-project-workspace.mjs --live --max-model-calls 28
```

These commands consume provider quota. Reports contain necessary metadata without credentials; user directories and native profiles do not enter public artifacts. Without `--live`, the script writes a not-run report. The request budget is limited to 4–32; exhaustion stops the run without weakening its acceptance conditions.

The native capability exercise passed six gates using 12 actual provider requests with deepseek-v4-flash and SDK/runtime 0.2.2rc2: native multi-turn file tools, independent verification, scoped delegation, in-flight interruption, restoration and stale-commit rejection.

Failed attempts are retained: an incorrect verifier message-state assertion ended one run; a 28-request run exposed main-assistant progress polling, subsequently fixed and tested with the installed SDK; another 16-request run completed only one of three participants, correctly producing a partial outcome rather than complete success. Raw reports remain in local QA data.

The final bounded exercise passed all eight checks with 22 provider requests, all returning HTTP 200, within its 28-request budget. It covered ordinary chat, model-proposed decisions, actual cross-chat source reads, at least two independent participant replies and summary delivery, targeted human answers, idle-team replies, cold restart and fresh activation after source revocation. The model actually registered three participants: two completed and one native turn failed, so the discussion outcome remained partial. Passing the script validates eight mechanisms; it does not mean every participant succeeded. Failed reports remain retained.

Further investigation traced the failure to the adapter's 4096-token output allowance. `HIVE_MODEL_MAX_TOKENS` now configures it, defaulting to 16384. The bounded rerun passed eight checks with 23 requests, all HTTP 200; all three participants finished and the discussion outcome was complete. Earlier partial reports were retained unchanged.

A subsequent independent project-only read review found eight boundary issues with added failing regressions: cold startup after project deletion, partial-discussion retry, internal channel identity injection, revocation in channel/execution history, lost receipts and stale UI callbacks, unactionable assistance acceptance, provenance of evidence-free native proposals, and exclusive source ownership during handoff. Fixes retain original human/model history without adding fabricated completion states.

The post-fix live exercise passed all eight checks with 21 requests, all HTTP 200; all three participants and the synthesis completed within the 28-request limit.

The final complete Node suite passed 409/409 with no failures, cancellations or skips. Python passed 7/7, along with TypeScript/Vite, 12 isolated browser flows and the source release gate. New browser coverage includes replacement synthesis after partial-perspective retry, lost team/discussion receipts, and late inspector/local-dialog responses after project navigation.

The original launch directory was fast-forwarded, built and restarted after a consistent backup. Read-only entry acceptance covered both languages, width 390 and eight historical inspectors, with zero page errors or attempted writes. All previous rows across ten tables remain unchanged, including 20 work records, two conversations, 35,620 legacy events and 176 original core events; project mappings/events were appended separately. Ten design/user-artwork hashes match. Environment verification used only size/mtime, without opening contents. The merged directory also passed 19 isolated checks and its release gate.

These checks do not establish unlimited scale, arbitrary task quality, broad platform support or long unattended durability.
