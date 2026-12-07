# Complete backup and restore

[简体中文](../backup-restore.md) · [Documentation index](../README.md)

These commands create private offline backups. Stop services using the data directory normally first. Backup shares the service's SQLite ownership lock. Active or unconfirmed native/terminal writers block backup; inspection never kills them. Data-directory precedence is `--data-dir`, process `HIVE_DATA_DIR`, the service configuration's `HIVE_DATA_DIR`, then the project's `data`. When needed, configuration loads from `HIVE_ENV_FILE` or the project `.env` without printing credentials; explicit directories or process variables need no file load. The default is project-rooted; explicit relative paths resolve against the caller's directory, so absolute paths are recommended. Preserve environment configuration outside the data root separately and privately.

```powershell
node scripts/backup.mjs backup release --data-dir "D:\HiveData" --output "D:\HiveBackups\release"
node scripts/backup.mjs verify --bundle "D:\HiveBackups\release"
node scripts/backup.mjs restore --bundle "D:\HiveBackups\release" --data-dir "D:\HiveRestored"
node scripts/backup.mjs restore --bundle "D:\HiveBackups\release" --data-dir "D:\HiveRestored" --apply
```

Restore defaults to validation only: without `--apply`, it creates no target. The target must be absent or empty; existing content is never overwritten. The legacy `node scripts/backup.mjs release` label syntax remains, but now produces a complete directory bundle rather than one SQLite file. Default bundles live in `hivescope-backups` beside the data directory. Historical `data/backups` database snapshots remain and are not complete restore bundles.

Bundles include a consistent database, CAS inputs/results, sessions, working copies including private Git metadata, settings, document indexes, command logs and writeback journals. Root QA/backups directories, coordinator files and SQLite WAL/SHM are explicitly excluded; other ordinary persistent files are not broadly discarded. Links, special files, traversal and case collisions are rejected. The contract covers a trusted host on the same machine/OS; it is not cross-platform session migration or an OS sandbox. Bundles may contain user files, conversations and tool arguments. Treat them as private data, separate from source releases.

The manifest is atomically published only after copying and validation. File/subtree identities are checked before and after copying. Validation checks actual CAS content addresses, workspace manifest file references, session identities and admitted input history. Candidate manifest digests and verifier digests are not mistaken for blobs. Actual official-SDK fixed-response tests demonstrate that existing history resumes in a new data root with first-turn content retained. A never-input activation needs durable prepared proof and retains its identity when using the official start API for its first input. Admitted input with missing history or receipts is rejected rather than reset. Legacy zero-input data without prepared proof is not presented as recoverable history.

External `.hivescope-*.before/.new/.rolledback` paths are derived from connections and operation records, then archived separately, including complete directory subtrees. Restore places them only under `backup-evidence/<backupId>/external`, never back into the original directories. Prepared, applying and needs_reconciliation writebacks remain held for reconciliation, retaining exact original journal bytes, status, hashes and evidence mapping. Accepted outputs, unknown effects and human holds are not reset. Original connection provenance remains: review actual original directories and restored records before continuing, and do not schedule the same work concurrently from source and restored data roots.

The entire bundle is checked before installation and all installed target content is checked again. `.hivescope-restore-incomplete.json` remains during installation. Failure retains the partial target, which the service refuses to open. Do not remove the marker to force startup; investigate and restore into another empty directory. The complete manifest and transformation receipt remain under `backup-evidence/<backupId>`. Existing native stop, compatibility, capability and effect-review mechanisms still apply. Copy success is not task completion or proof of an unknown operation's outcome.

Embedded shutdown also settles owned document/file resources before releasing the data lock. See [framework hardening](framework-hardening.md) for final acceptance evidence; fixed-response SDK tests and real-model quality remain separate claims.
