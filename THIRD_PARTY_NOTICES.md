# Third-party rights and provenance

[简体中文](THIRD_PARTY_NOTICES.zh-CN.md)

HiveScope Agent's community/commercial grants apply only to project material dongtl is entitled to license. Dependencies, quoted material, generated outputs containing third-party material, and third-party trademarks are not relicensed by the project. A dependency's top-level SPDX expression is not proof that all embedded payloads share that license.

## Recorded inventory

[third_party/dependencies.json](third_party/dependencies.json) records exact locked package versions, declared license expressions, original document paths and SHA-256 hashes. At this preparation stage it contains 224 npm dependency records, 8 installed required Python distributions and 165 verbatim license/notice documents. Run `npm run audit:licenses` with installed locked dependencies and the intended Python interpreter to update it deliberately. `npm run check:release` verifies the committed documents and lockfile inventory; it does not contact a model or silently regenerate the audit.

The npm runtime closure declared by this project includes Lucide React (ISC with its bundled Feather attribution), React/ReactDOM/scheduler (MIT), stream-json/stream-chain (BSD-3-Clause), and react-markdown/remark-gfm with their transitive dependencies (individual declarations and original texts are recorded in the inventory). Preserve the **complete** original files, including Cole Bemis/Feather and Lucide contributor notices. Toolchain files include Vite and Rollup bundled declarations and TypeScript's separate ThirdPartyNoticeText.txt; they must not be reduced to the packages' top-level MIT/Apache labels. MPL, Apache, BlueOak and other expressions remain recorded as declared.

The required Python distributions include DeepSeek Harness SDK/runtime-bin, pydantic/core, annotated-types, typing-inspection, typing_extensions and pypdf. MIT, PSF-2.0 and BSD declarations remain separate. pip/setuptools are environment tools, not declared HiveScope Agent runtime dependencies. All archived documents under [third_party/licenses](third_party/licenses) retain their original text; their licenses govern those materials independently.

## Native runtime: unresolved scope and payload terms

`@deepseek-ai/dsh-fs-patch` is pinned to 0.2.2-rc.2 and used through its public pure parser API. Its package metadata says MIT, while its complete [LICENSE](third_party/licenses/npm/_deepseek-ai_dsh-fs-patch-0.2.2-rc.2/LICENSE) also identifies OpenAI portions under Apache-2.0 and preserves the upstream modification notice. Both texts and copyright notices are retained without edits. Peer dependencies are recorded separately. HiveScope's community/commercial terms do not replace upstream grants; no installed Harness SDK/runtime source is modified.

The installed DeepSeek runtime-bin distribution declares MIT at the top level. Its [upstream notice](third_party/licenses/python/deepseek-harness-runtime-bin-0.2.2rc2/THIRD_PARTY_NOTICES.md) explicitly does **not** describe a complete transitive native closure. It includes broader direct-dependency and optional-payload disclosures.

That notice references Claude Agent SDK 0.3.263/platform packages and Claude Code 2.1.263 with special README/LICENSE terms. The referenced independent terms were not separately available among the installed distribution's readable license documents in this check. The upstream statement about an owner's distribution authorization is not a new license from dongtl and does not establish general commercial-use permission.

The upstream metadata says the wheel includes a native CLI/closed Node tree and helper/skill material, while LibreOffice sidecars, CPython/authoring libraries, standalone Node and pnpm are explicitly downloaded optional resources. Its disclosed LibreOffice MPL/source obligations do not establish that every such component is in the current wheel. Neither the notice nor a directory name proves the exact payload closure.

**Source-only scope:** the prepared release does not redistribute `.venv`, node_modules, SDK/runtime executables or optional sidecars. No dependency-license blocker to this original source-only scope was established by the reviewed metadata. That is not a certification of the runtime's binary closure or of unrestricted commercial use.

**Before bundling or external commercial hosting:** establish the actual shipped/used components, retrieve their applicable special terms, preserve required notices/source offers and obtain any needed permissions. The source release check reports this unresolved item; a bundled/commercial-runtime scope is not cleared. A separate HiveScope Agent commercial grant cannot replace upstream permissions or model-provider terms.

## Assets and documentation

[third_party/assets.json](third_party/assets.json) separates new generated fixture screenshots from historical assets with incomplete provenance. New public screenshots come from this project's isolated browser fixtures, contain no uploaded user documents, and illustrate UI behavior rather than live-model success. Their actual hashes are recorded.

Historical design exports, the Pen file and older screenshot copies do not have complete authorship/material evidence in the checked files. Some have matching generator names/dimensions, but this is not proof of identical origin. They remain available in the private development checkout and are excluded from the clean export. Missing provenance is recorded as uncertainty, not an infringement finding or a claim of ownership.

Publish from the verified clean source export rather than exposing the private development history. Do not add unlicensed documents, photos, fonts, icons or example inputs to releases merely because they are locally accessible. New or updated assets need source/permission records.

References to DeepSeek, Claude, Node, React, Lucide and other projects identify dependencies or disclosures. No affiliation, trademark registration or endorsement is claimed. This inventory preserves evidence and known gaps; it does not warrant that no possible rights claim exists.
