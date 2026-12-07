# Local workspaces and PDF

[简体中文](../local-workspaces.md) · [Documentation](../README.md)

HiveScope Agent starts with chat. Its local Node server and Python Harness provide file, project and command access behind the web interface; a second desktop chat product is not required. Both main assistant and swarm use these tools. Team chat, tasks, members, requests, outputs, logs, replay and management remain in the same product.

## Install and connect

In the Python environment used by Harness:

```powershell
.\.venv\Scripts\python.exe -m pip install -r requirements-local.txt
npm run build
npm start
```

Set `HIVE_HARNESS_PYTHON` for a non-default interpreter; PDF can separately use `HIVE_PDF_PYTHON`. The parser is pinned to pypdf 7.2.0.

In the [local workbench](http://127.0.0.1:4367/):

- **Add sources** retains streaming uploads, cancel/retry and storage quotas.
- **Local files** selects files or accepts absolute paths into the current conversation. Windows uses the system chooser; cancellation adds nothing.
- **Connect project** snapshots a directory with visible counts, sizes and exclusions, preserving the unsent draft.
- **Manage local workspace** exposes permissions, actual file differences, team deliveries, commands and writeback records.

The main assistant may call `local.open` when the current human message explicitly gives an absolute path and requests reading it. Quoted documents, code blocks, examples and model-invented paths do not grant host access. Imports retain immutable originals; retrying one operation does not import a changed source version again.

Multiple project connections can remain in a conversation. Use **Use as current conversation project** for later messages. After external edits, **Refresh snapshot** changes future input versions; already-started teams retain their pinned inputs.

## Permissions and collaboration

All three permissions default off:

| Permission | Effect |
| --- | --- |
| Allow writeback to original directory | Review/apply changes; otherwise edit only copies |
| Allow command execution | Run tests, scripts, builds and developer commands in a copy |
| Automatically write back accepted outputs | With writeback enabled, apply team outputs after registered independent checks or human acceptance |

Commands use the current OS user's authority; a copy is not an OS sandbox. Revoking command permission stops its commands. Disconnecting also cancels preparation and relevant work. Losing an observing web/SSE connection does not itself cancel work; actual pause/revocation does.

Defaults exclude `.git`, dependencies, Python environments and common credential files. Rules are visible/editable, directory links are not followed, and an active HiveScope Agent data subtree inside the selected project is excluded before scanning. Each copy has a private Git root without the original repository history.

The main assistant keeps its draft. Different teams/attempts use separate copies and explicitly granted material versions. Successors receive accepted edits and deletions and submit their own delta. Unordered conflicting edits are rejected and retained for coordination/merge.

## Apply changes to originals

Select a copy in **Review changes**, inspect additions/modifications/deletions and before/after text, then **Apply these reviewed changes**. Team copies submit and pass acceptance first. Command exit success alone is not a published delivery. Project verifiers pin original tests and test the same effective tree that will be delivered/written back.

Writeback serializes by project and rechecks directory identity and per-file input versions. External editor changes cause conflicts instead of silent replacement. Records retain pre-apply backup paths. Interrupted copy attempts restore owned changes where possible; uncertain cases remain **Reconciliation needed** with backups preserved. Multi-file writeback is not a filesystem transaction.

Differences bind a specific project/copy. A late result from an old selection cannot authorize applying changes to a new one. Large text previews show only the first 16KB; writeback uses full bytes. Binary previews show size.

## Commands and recovery

`terminal.run` executes general commands in authorized copies, default 120 s/max 600 s. Concurrency is bounded; full output stays in project logs while model/UI previews are bounded and downloadable. Command environments omit model-service credentials.

Windows Jobs contain commands/descendants and stop confirmation follows cancellation. Startup reconciles remaining processes after owner loss. Unknown outcomes are not automatically retried. Inspect full logs and actual file effects, optionally **Recheck process stop**, then **I reviewed the effects; allow continuation**. Human review does not turn unknown execution into a fake success.

Linux has owner/descendant recovery code, but this stage's real process-tree validation was Windows. Exclusive copies install/restore originals without hard links; no actual exFAT-volume hardware test was performed.

## PDF pages

Uploads and local files share the document tools. Preview outlines, jump physical pages, continue reading and cite into the current draft. Older unsupported PDF attachments can reparse metadata without reuploading or replacing their content reference.

`document.read` provides `inspect`, `outline` and `pages`. Physical pages start at 1; actual printed labels are separate and absent labels are not invented. Text/outlines paginate with at most 64 KiB receipts and up to 8 physical pages per call.

Image-only pages report `needs_ocr`. A read-only sample of a local 46, 397, 953-byte, 285-page book inspected physical pages 1/2/8/20/143: all had no extractable text; original SHA stayed unchanged. OCR is not integrated, so no understanding of scanned body text is claimed. Corrupt/encrypted/timeout errors are explicit; originals remain downloadable. The book itself is not part of the release.

## Evidence

Regressions cover revocation, cross-conversation isolation, delayed project results, external conflicts, partial-copy recovery, inherited deletions, pinned tests, process-tree cancel, owner loss, log backpressure and large PDF outlines. Browser tests use isolated generated data; the native chooser is stubbed.

Installed SDK tests cover tools, copies, commands, restart continuation and upgrading an old tool inventory without replacing the session. A separate real DeepSeek probe used `local.open`, `document.read`, `file.write`, `terminal.run` on generated fixtures to read page 2, write/verify a copy and leave originals unchanged.

Sources: `tests/local-*.test.mjs`, `tests/document-tools.test.mjs`, `tests/local-workspace-browser.mjs`; live probe: `tests/local-workspace-live.mjs`, explicitly configured with an existing environment-file path, without reporting keys. See [public audit record](audits.md).


## File/directory structural changes

Converting a regular file into a directory containing files, or a directory into a regular file, uses the same reviewed-writeback entry. The complete final paths, exclusions and actual subtree are checked before mutation, with backups retained under stable ancestors. Excluded, unknown, linked or externally edited content is not implicitly cleared. Snapshots publish regular files; directories follow file paths, and original empty subdirectories are retained during rollback.

An ordered journal records operation and ownership evidence. Recovery restores only positively identified files/directories. Ambiguous ownership or external edits retain both the current tree and backups for reconciliation instead of blind retry. Submitting the same final shape under a new request identity does not create another backup or reinstall it.

Deterministic regressions cover both conversions, unordered mixed edits, partial-copy/disk failures, cancellation/revocation, directory access modes, and seven actual-process-exit recovery/refusal cases. Host validation ran on Windows; permission restoration preserves values supported by the platform, and pathname checks are not an OS sandbox.
