# Large files, storage budgets and swarm reads

[简体中文](../large-files.md) · [Documentation](../README.md)

Attachments and worker artifacts use one file policy. By default there is no per-file, per-conversation, per-artifact or per-submission byte ceiling; admission follows available disk space with a 512 MiB reserve. **Files and storage** changes these budgets. A blank value means available space. Tightening a budget affects future operations and never removes existing files.

Settings live in `settings/files.json` under the data directory. Before upload or retry, the UI reloads the server policy; the server makes the final decision. Version conflicts require reload. Stable operation IDs make network retries idempotent. Startup-locked fields are read-only.

| Environment variable | Meaning | Default |
| --- | --- | --- |
| HIVE_FILE_MAX_BYTES | Upload bytes per file | Unset: no byte ceiling |
| HIVE_CONVERSATION_MAX_BYTES | Attachment bytes per conversation | Unset |
| HIVE_ARTIFACT_MAX_BYTES | Bytes per artifact | Unset |
| HIVE_CANDIDATE_MAX_BYTES | Artifact bytes per submission | Unset |
| HIVE_STORAGE_RESERVE_BYTES | Disk reserve | 536870912 |
| HIVE_FILE_IO_CONCURRENCY | Concurrent writes/imports/copies | 2 |
| HIVE_FILE_READ_CONCURRENCY | Concurrent shared-source reads | 4 |
| HIVE_FILE_BATCH_COUNT | Files in one selection | 1000 |
| HIVE_FILE_ATTACHMENT_COUNT | Attachments per conversation | 1000 |
| HIVE_FILE_IO_TIMEOUT_MS | Total file-operation budget including queue | 600000 |
| HIVE_FILE_STALL_TIMEOUT_MS | No-progress budget after admission | 30000 |

Empty or zero byte-ceiling variables mean unlimited bytes; zero reserve disables the reserve. UI MB values use 1024² bytes. A submission permits at most 500 files. Counts, concurrency and timeouts manage resources without asking ordinary users to predict agent counts.

## Streaming and durability

Uploads compute SHA-256, validate UTF-8 and build sparse record indexes while receiving bytes. After synchronizing the temporary file, registration moves it into content-addressed shared storage. Registered originals remain intact. Cancellation or failure removes temporary files, including cancellation during the saving phase. If registration already completed, its server receipt is authoritative; retrying the same operation does not register another attachment.

All writers reserve space first. Unknown-length streams grow reservations in small windows; uploads, copies and candidate imports share the balance. Actual writes consume reservations. Candidates are written in an unauthorized, private staging directory on the same volume and renamed atomically so concurrent submissions cannot see partial prefixes. Startup cleans known staging remnants. Cancellation stops active read streams and releases capacity after actual settlement; service shutdown waits for those operations. HTTP upload timeouts cover the file budget instead of ending at Node's default five-minute boundary.

Original, candidate and published downloads stream over GET/HEAD and support a single HTTP byte range. Invalid ranges return 416. Provenance, validation status and versions remain available. SHA checks are cached and persisted by file identity, size and timestamp; identity changes trigger a new streaming verification instead of rescanning a large file on every 64 KiB read.

## Agent tools

Each member sees only assigned, pinned material versions. `source/index.json` lists the authorized catalog; model input contains a bounded preview. Workers read authorized shared-blob ranges without making a full source copy per member.

- `file.read {path,offset,length}` reads at most 64 KiB of UTF-8. Follow `nextOffset`; character boundaries are preserved.
- `file.read {path,view:"partitions",cursor,limit}` returns at most 32 partitions per page. CSV/TSV indexing handles BOM, CRLF, escaped quotes and multiline cells, with header/data ranges, record counts and `safe`. Text uses line indexes. Very long records stay whole rather than being cut at 8 MiB.
- `file.write {path,content}` accepts up to 512 KiB of text per call for code or small files.
- `file.write {path,sourceParts:[{path,offset?,length?}]}` streams up to 64 authorized byte ranges into one candidate. It can combine a header and CSV partition, or copy a full source, without putting the file into model arguments. It is mutually exclusive with `content`.

Stable `operationId` receipts survive retries. Originals are read-only. Out-of-scope paths, escaping links, invalid ranges, source changes and stale task fences are rejected. Partition tools provide material operations; task requirements and the model still decide the division of work.

## Artifacts and independent validation

Candidate imports stream from authorized, resolved local paths, not arbitrary host paths selected by the model. Identity is checked before and after import, and task fences at registration/publication. The former internal 10 MiB/100 MiB candidate limits were replaced by the common policy too.

The CSV checker streams row counts and selected numeric-column totals. It checks quote placement, bounds the raw header and each selected numeric field to 1 MiB, and supports at most 65536 columns. Exceeding those parsing budgets explicitly fails this checker; the original remains readable in partitions. Pinned `stream-json@3.9.0` parses JSON summaries in a separate V8 worker with heap/depth limits. Only top-level `count` and `sum` enter the receipt; large additional fields remain in the artifact. Last duplicate fields win; nested names do not count as top-level fields.

Code-check workspaces copy files as streams and preserve the uploaded test digest; replacing tests cannot earn a pass. Preparation uses the file budget; actual Node tests retain a 20-second budget. MCP transport uses the file budget plus 50 seconds, native turns plus 120 seconds by default; explicit test budgets take precedence. Cached permission templates do not change disabled plugins, tool levels or authorization scopes.

Text range reads require UTF-8. Unsupported binaries remain stored and labeled. Large-file admission does not itself provide OCR, arbitrary JSON semantic partitions or unlimited model context. The later [local-workspace support](local-workspaces.md) adds PDF page extraction. Sparse indexes merge adjacent segments after 65536 entries. Blob storage remains single-machine, single-writer.

## Historical validation and reproduction

`node tests/large-files-memory.mjs` uploads a 128 MiB CSV over real HTTP into an isolated process with a 96 MiB JS heap. Three controlled adapters exercise scheduling, authorized reads/writes, import, independent SHA validation, publication and a full checksum-verified download. On Windows/Node 24.14.0, RSS increased from about 70 to 100 MiB: 29.75 MiB, peak two writes, zero source materialization copies, zero final reservations. An earlier same-process fetch measurement increased 153.8 MiB; its client overhead is not a server residency measurement. These are scenario observations, not universal memory bounds.

`node tests/large-files-native.mjs` uses installed DeepSeek SDK/runtime 0.2.2rc 2 with fixed local responses. It checks MCP parameters, about 53 seconds of continuous 12 MiB transfer, stall termination and output checksums. This proves SDK/tool compatibility, not autonomous real-model coordination. The independent streaming checker verified 1, 048, 576 CSV rows and totals and rejected a wrong total. Data directories are isolated.

Targeted cases cover 11 MiB chat upload, a 101 MiB original-test workspace, large JSON extra fields, UTF-8 pagination, range downloads, cancellation/shutdown, space competition, settings conflicts, scope checks, idempotency and stale fences. Headless browser checks cover desktop/mobile settings, drafts and existing chat/management flows. Historical local evidence is under `data/qa/large-files/` and is not shipped in the source export.

Prototype bounds diagnostics produced a known y-coordinate false positive; schema geometry and browser screenshots were checked separately. Browser acceptance determines actual product dimensions.

The 2026-12-03 original-entry delivery passed 278/278 tests with no skips/cancellations, build and browser checks, and a 52.9-second native copy rerun. Read-only acceptance preserved 20 work records, one conversation, two messages, eight table digests, original user files and ready `deepseek-v4-flash`. Backups and reports remain privately under `data/qa/large-files-delivery/`; these are historical counts, not the current suite total.
