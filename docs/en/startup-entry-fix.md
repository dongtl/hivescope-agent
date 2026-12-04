# Startup entry correction — historical record

[简体中文](../startup-entry-fix.md) · [Documentation](../README.md)

This is the first entry-fix record. Further 2026-12-03 feedback identified disconnected experiences; the later [unified workbench](unified-workbench.md) defines current behavior. The explicit historical mode and chat-first record-link routing below were subsequently replaced by the unified entrance.

Stage status: fixed, merged into original main and running on 4367. The accepted design starts with chat, creates conversations and starts work through messages, without member/run forms.

## Causes

Original main remained at `e413a40`, so 4367 served the old interface; new code existed only on feat/v2-core and preview 4368. Preview validation had not been followed by actual original-entry integration. Historical compatibility also retained a Create run form despite the accepted removal.

The old page put a run ID into its URL on initial load; the new version chose the old layout from that parameter. Refreshing an existing tab returned to the old mode. The first fix required explicit historical mode; old ordinary links opened chat with a record link preserving replay position. Later unification superseded this routing.

## Steps

1. Add read-only browser acceptance for normal startup; historical pages must lack creation and return to chat.
2. Remove historical create forms/buttons, retaining records/details/replay/unfinished-work recovery. Rehearsals prepare data through developer compatibility APIs.
3. Build, full regression/relevant browser checks, read-only review and integrate the accepted branch into the original project.
4. Back up idle data, restart 4367 with original configuration/data and test the user's real URL. Preserve records and uncommitted files. A separate preview is not delivery.

## Observed acceptance

- Main fast-forwarded from `e413a40`; configuration/uncommitted-file digests stayed unchanged.
- Consistent backup: `data/backups/before-chat-entry-20261203T060121Z/hive.sqlite`, integrity `ok`.
- Deployed homepage was chat, input fit 1440/390 px, record links retained replay position. Historical pages had no create form and could return to chat.
- Before navigation the deployed browser blocked non-GET/HEAD API calls. No writes, creation or model calls were attempted; private report: `data/qa/startup-entry-integration/deployed/report.json`.
- All 20 original IDs/statuses/creation times remained. One old record had 5 tasks and 112 continuous events; replay opened. Preservation evidence remains in that private QA directory.
- Production build passed; Node 221/221, no skips, 224.1 s; Python 7/7, 0.841 s. Conversation, old desktop/mobile, group controls and replay passed.
- A300 ms group fixture missed its first task's working window; database evidence showed it finished in 312 ms. Repeating at the production-default 4300 ms cadence passed unchanged assertions. No production scheduling/time limit was weakened; failed logs remain.
- Read-only review found a missing historical route in tests. Mobile/group/scale/developer links were adapted. Mutating historical tests require an explicit isolated instance.

Future delivery still verifies the actual original entrance. This stage added no remote requests; model capability reused its existing passing report.
