# Preparing a source release

[简体中文](../releasing.md) · [Documentation](../README.md)

This is **source-available**: unchanged PolyForm Noncommercial 1.0.0 plus a separate internal-use permission. Personal/company internal use is free; external commercial offerings need separate written authorization, subject to rights already granted by the base license. The license files control. Do not describe this restriction as OSI open source.

## Before export

1. Verify `dongtl` attribution, third-party provenance and contribution authority. Keep explicit CLA acceptance for outside contributions; a normal PR/sign-off does not automatically permit commercial relicensing.
2. Run `npm ci` and install `requirements.txt`. After dependency changes, run `npm run audit:licenses` and review inventory/full notices. No model credential is needed for the audit.
3. Run `npm test`, `npm run build`, `npm run check:release`, install the test browser and run `npm run test:ui`. Configured remote CI is not evidence of an actual remote run.
4. Check both interface/doc languages. Preserve original user/model content. Use isolated-fixture public screenshots with generator/SHA-256 in `third_party/assets.json`; screenshots are not live inference or benchmark evidence.
5. Commit releasable source. Keep local environment, data, private Git history and user files out of release materials.

## Export and inspect

`npm run export:source` requires committed tracked/index changes. It uses Git archive at HEAD, parses the actual tar entries, checks release scope and writes a new `data/releases/HiveScope-source-<commit>-<time>.tar.gz` plus per-file hash manifest. It never overwrites an archive or pushes.

The archive excludes Git history, `.env*`, data, runtime/dependency directories, build output, private development plans, Pen files and historical images with unresolved provenance. `config/env.example` is the tracked setup template. Original assets remain privately preserved; filenames alone establish neither authorship nor infringement.

Extract in a fresh directory, verify the manifest, then run `npm ci`, tests, build and release checks. The project repository is [dongtl/hivescope-agent](https://github.com/dongtl/hivescope-agent). Prepare its initial publication from **clean source**, without the private development history. Later uploads must preserve existing public commits and be fast-forward pushes; do not force-push a new snapshot over public history. Repository upload/publication are separate actions, never performed by the export script.

Checks verify license hashes, inventory, public links, image provenance and strong sensitive-source patterns. They read only releasable source, never actual environments/user data/runtime profiles. Pattern scans are not complete secret/history audits.

## What a source check does not clear

SDK/runtime are separately installed and not bundled. Some independent native-payload terms remain unavailable; see third-party notices. Passing source checks does not clear a bundled binary or commercial hosted service. Our commercial permission covers only rights we can grant. Broad native-platform support, endurance, arbitrary formats and universal swarm speedup remain unproven.
