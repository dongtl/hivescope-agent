# Main-assistant sessions and application context

[简体中文](../conversation-context.md) · [Documentation](../README.md)

Work and source previews share a 16 KiB budget measured from actual UTF-8 JSON. The selected work and its verified outputs take priority; omission counts are explicit, not deleted history. `hive.progress` uses the same budget. `workCatalog.path` is a pinned read-only JSONL catalog; each entry exposes a `detailPath` for complete team, task, draft, artifact and pending-question metadata through existing `file.read` offset/length/nextOffset reads. Refresh creates a new version without changing earlier pins. Reads and stream chunks recheck deletion, withdrawal and cancellation. Discovering metadata does not grant unselected work output bytes. Selected-or-single-work output grants, official Harness history and application transcript access remain intact.

The assistant continues the same DeepSeek Harness native session. Ordinary follow-up turns no longer resend the database's last 12 messages in every input JSON. Harness maintains/resumes native history and manages its context. Failure to resume is explicit; the application does not silently replace the session with a truncated transcript.

Each turn retains its current message, authorized source catalog and current work facts. Visible answers may be corrected from actual control receipts, clarification or display limits. `applicationUpdates` synchronize those corrections by message ID. Pending IDs clear only after successful input, checkpoint, tool receipts and turn completion. Failure, interruption and unknown outcomes retain them for reconciled retry. Corrections produced during a turn remain for the next turn.

To check what the user saw or retrieve application records absent from native history, the assistant uses existing `file.read` on `source/conversation.jsonl`: a virtual read-only snapshot in its scope, read in chunks at most 64 KiB with UTF-8 boundaries intact. It creates no complete disk copy per turn. Only settled user-visible fields of the current conversation are included—not queued future input, other conversations, private native-session references or internal receipts. Failed historical inputs are context, not instructions to replay effects.

An upgraded conversation sends one recent visible-answer checkpoint, then only new corrections. Synchronization version and pending IDs live in private master state, without changing user messages/public projections.

The installed SDK/runtime with a local fixed-response transport verified eight turns, more than 12 messages, first-turn memory and the same session ID after service close/reopen, correction recovery and real MCP reads of the virtual record. No API key or remote model was used; this does not prove improved answer quality.

In the fixture, user/assistant messages each contain about 1000 Chinese characters. Eighth-turn application input decreased from 42044 to 6318 bytes by removing 12 duplicate messages. These numbers measure only application JSON; complete provider requests still include Harness history. They are not total-token, cost or latency reductions. Upgrade does not erase/rewrite native history.

Private reports: `data/qa/conversation-context`; original-entry backup/read-only acceptance: `data/qa/conversation-context-delivery`. Unknown receipts, truncated replies and repeated history reads have regressions that failed before fixes.

Historical 2026-12-03 regression: Node 245/245, zero failures/skips, 256.3 s; build passed. The eight-turn SDK fixture made 9 local requests. First-turn content appeared in resumed native input before reading the application record; MCP access passed, complete disk copies 0. Seven review cases, chat/upload/delivery/retry/navigation at 3 viewports, management and two-window checks passed. Two Important findings plus a disk-copy accumulation issue elevated to Important were fixed in one pass, none deferred at that stage.

Original main received `e89d2f0`, was built/restarted on 4367 with the same configuration/data and model readiness. A consistent SQLite backup preceded delivery. Original 20 works, 1 conversation, 2 messages and 8 table digests remained unchanged, as did 2 user-file hashes and environment metadata. Read-only deployed chat/log/replay/compatibility acceptance made 0 writes and saw 0 page errors. User conversations were not used for experiments. These are historical stage counts.
