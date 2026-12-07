# Embedded Harness integration

[简体中文](../embedded.md) · [Documentation](../README.md)

`createEmbeddedHive` in `examples/embedded-core.mjs` and the web executor share `harnessBoundary`. The default is the official full `sdk` profile. HiveScope does not replace or modify Harness internals; native file, shell, web, subagent and background-job tools remain upstream. Exact inventory depends on the installed version and provider. The original 0.2.2rc2 default inventory does not directly advertise apply_patch. The full application composition enables the official public `tool-fs.applyPatch:true` setting and checks every target through the same-version upstream parser. Actual fixed-response SDK tests verify its `input` schema, native execution, immutable-source rejection and independent publication. The legacy minimal profile retains its existing inventory.

Pass `dataDir`, `definitions`, `modelSlots` and optional `config`. `config.permissions:false` explicitly selects the legacy minimal profile and requires a matching capability report. There is no silent fallback. The report profile and the actual opened/restored session profile and SDK/runtime versions must match before input. A mismatch closes the opened session and releases admission only after confirmed cleanup; uncertain cleanup still requires reconciliation.

Set `permissions:{mode:'embedded',provider}` for host callbacks. The web composition explicitly selects `mode:'conversation'`. A conversationId does not select the permission host.

| Callback | Contract |
| --- | --- |
| `state(owner)` | Synchronously returns `{preset,revision}`; increment the nonnegative integer revision on permission changes |
| `request(context,request,{signal})` | Returns `{outcome:'allowed-once'|'rejected'|'cancelled'}`; request retains official operation IDs, tool and arguments |
| `question(context,request,{signal})` | Returns `{cancelled:true}` or `{answers}` matching original question IDs/options |
| `authorize(context,call,outerDecision)` | May narrow authority; cannot override an outer scope denial or bypass required approval |
| `catalog` / `applied` / `delivered` | Observe the official inventory, confirmed configuration and original decision-delivery receipt |

Without request/question callbacks, the host explicitly rejects/cancels. Callbacks should honor signal; the framework also stops waiting after cancellation or timeout, and late answers cannot grant authority. Approval waits extend the current lease, and an approval ID cannot regrant one-operation authority. The default approval timeout is one hour; explicitly configure `config.approvalTimeoutMs` if needed.

Fences, pinned sources, read-only roles and durable native effect receipts work without the web service. Native writes/commands remain denied for team_chat, discussion, discussion_summary and project_coordination even with a full-access host. Existing web main-chat permission flows remain. All entries share model admission; the full SDK counts actual requests without also reserving a whole-turn slot. Registered work, shell success and model prose are not delivery: candidate staging, independent verification and publication remain required.

This is a trusted single-machine host design, not an OS sandbox. Host callbacks and verifier extensions are trusted server-side code. Fixed-response SDK evidence is kept separate from live-model quality and production capacity claims.


## Main-chat work intent and receipts

Conversation messages optionally accept `workIntent`: `{schemaVersion:1,kind:'chat'}` for explicit chat, or `{schemaVersion:1,kind:'work',action:'start'|'resume'|'revise',executionId?:string}` for a work operation. Start omits the intent executionId; resume/revise may bind existing work in this conversation. A trusted host supplies intent; source documents and model prose do not. Ordinary chat needs no mode or team-count form. Older requests retain their original digests and behavior; legacy `newWork:true` still supports business work and read-only team discussions.

`message.routingReceipt` distinguishes requested, registered, needs_clarification, not_registered, failed and blocked. Registration derives from the original message's committed domain receipt and owned conversation/work identity. Model claims, message markers and native tool success are not substitutes. An explicit request without registration retains the input and a retry outcome. Browser retry preserves the original clientId, intent and locale without replacing a newer composer draft. Explicit work turns coordinate registration in main chat and retain implementation tools in workers; ordinary chat tools remain available.

Restart reconstructs routing from domain receipts. Original-message retry hands back only its owned work; pause, cancellation, uncertain effects and independent human holds retain existing controls. Registered does not mean delivered: candidate verification, publication and original-directory writeback have separate receipts. This contract does not claim perfect natural-language intent detection.
