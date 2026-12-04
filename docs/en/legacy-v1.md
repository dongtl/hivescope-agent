# Historical executions and compatibility APIs

[简体中文](../legacy-v1.md) · [Documentation](../README.md)

Normal use starts in the [chat workbench](http://127.0.0.1:4367/): create a conversation, upload sources, discuss or request a delivery. There is no old Create run, online-member quota or run-configuration form in the normal interface.

## View old records

Work history lists historical and new work together. `?run=<id>` and `?view=legacy&run=<id>` open the specified record in the same workbench and preserve its replay hash; `?view=legacy` alone maps to the history list. The same navigation exposes tasks, members, chat, requests, outputs, logs and replay. New chat returns to ordinary conversation; empty history offers a conversation entrance.

Existing records are not presented as new conversations. Original data directories, task IDs, events and files are preserved. Startup recovers unfinished work with the existing protocol.

## Developer compatibility

V1 HTTP APIs remain for integrations/repeatable experiments: `GET /api/runs`, snapshots, events and deliverable download. `POST /api/runs` is a developer compatibility API; the browser history page does not use it to create work.

Old browser smoke flows prepare rehearsal data through that API in isolated directories, then check history, takeover, blocking, replay and download. Never point mutating fixtures at personal production data.

```powershell
node scripts/verify-v2.mjs --live --max-model-calls 64
```

This includes independent V1 recovery/historical browser flows and explicitly calls the model for V2 work. See [coordination](coordination.md) and [validation](v2-validation.md).
