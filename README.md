# HiveScope Agent

[English](README.md) · [简体中文](README.zh-CN.md)

A conversation-driven multi-agent runtime and local workbench for observing, reviewing and intervening in team collaboration.

## Project scope and maturity

HiveScope Agent is a general-purpose multi-agent collaboration framework for scenario-specific development, currently in **Alpha**. It explores task organization, team coordination, context isolation and sharing, tool execution, human intervention, delivery verification and observability. It provides a foundation for studying collaboration mechanisms, validating workflows and building domain-specific agent applications.

Practical applications require adaptation to their intended use cases, including domain knowledge and data, specialized tools, task and team structures, business acceptance criteria and human oversight. Results depend on how well these choices fit the problem; adding more agents does not inherently improve outcomes.

The current release is suitable for experimentation, prototyping and custom development. Production adoption requires further work on permission isolation, resource and cost controls, monitoring and operations, together with scenario-specific evaluation and sustained testing under realistic workloads. Existing tests cover defined environments and conditions. The framework’s overall engineering maturity continues to evolve.

**Harness integration.** HiveScope Agent currently uses the [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) SDK for native agent sessions, context/history management and scoped tool execution. HiveScope Agent implements the surrounding cross-team coordination, versioned delivery and acceptance, recovery, and visualization. This is an independently maintained project; no official affiliation, partnership or endorsement by DeepSeek is claimed.

DeepSeek Harness's own code remains under its [MIT license](https://github.com/deepseek-ai/deepseek-harness/blob/master/LICENSE), with its copyright and permission notices preserved. HiveScope Agent's licensing covers only rights its author can grant; it does not restrict standalone use of DeepSeek Harness or replace third-party/model-service terms. See [third-party notices and runtime limitations](THIRD_PARTY_NOTICES.md). Descriptive use of the name follows the upstream [brand guidelines](https://github.com/deepseek-ai/deepseek-harness/blob/master/BRAND_GUIDELINES.md).

**v0.1 Alpha · Source-available · Free personal/company internal use · Separate authorization for external commercial offerings.** See [LICENSE](LICENSE), [internal-use permission](COMMUNITY_PERMISSION.md) and [commercial licensing](COMMERCIAL-LICENSE.md). These grants cover only rights the author can grant; third-party components keep their own terms.

![English workbench using generated UI test data](docs/images/workspace-en.png)

This is the real interface with generated test data. The screenshot does not prove a live model task, large-scale inference concurrency or benchmark success.

Chat, the hive scene, group messages, outputs, complete logs and event replay now share one work context. Inspection stays independent of the send target, and pending actions can be scoped to work, chat or project. See the [unified experience guide](docs/en/unified-hive.md) and [validation with limits](docs/en/unified-hive-validation.md).

## What it does

Start a conversation, discuss an idea, add sources, or request a concrete deliverable. The model decides whether to organize work and how to delegate. Chat does not require creating a run or predicting an agent count.

- **Versioned collaboration:** private team histories, explicitly shared material versions, and attempt/input/ownership/lease checks. Revised inputs invalidate affected downstream work; stale results cannot publish.
- **Persistent project workspace:** optional named projects, multiple chats and reusable logical teams. Discuss before execution, message an idle team, share exact source versions, and confirm or revise project decisions. Running counts reflect actual model sessions.
- **Checkable delivery:** freeze candidate files before independent verification or human acceptance. Pin original tests. Retain both inputs when resolving conflicting changes.
- **Real local work:** select files or connect projects. Main-assistant and team attempts use independent copies. Commands, reviewed writeback and automatic writeback after acceptance have separate permissions.
- **Human intervention:** continue chatting, answer a team, pause selected work, revise requirements and reconcile uncertain effects. A requested stop and a confirmed stop are separate facts.
- **Observable collaboration:** inspect teams, members, tasks, requests, sources, outputs, diagnostics and event replay from the same conversation. History reconstructs recorded state without inventing missing events.
- **Readable replies:** Markdown headings, lists, quotes, code blocks and GFM tables in model replies and team chat. Markdown file previews switch between rendered content and original source; long code and wide tables scroll within their pane.
- **English and Chinese:** switch language without resetting native sessions, drafts or open inspectors. Fixed UI/system text is localized; original user/model text, files, identifiers and raw logs stay unchanged.

## Install

Use Node.js **24** (minimum 22.13) and Python **3.11+**. Windows has runtime validation. Other platforms do not yet have equivalent native-process validation; a frontend build does not establish full runtime support.

For a **new installation**, run in the project directory:

```powershell
git clone https://github.com/dongtl/hivescope-agent.git
cd hivescope-agent
npm ci
py -3.11 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
Copy-Item config/env.example .env
```

POSIX equivalents are `python3 -m venv .venv`, `.venv/bin/python -m pip install -r requirements.txt` and `cp config/env.example .env`.

Fill `DEEPSEEK_API_KEY` in the local `.env`. Default model: `deepseek-v4-flash`; `HIVE_MODEL` must name a model available to your account. **Keep existing `.env` and `data/` when upgrading.** The tracked template is **config/env.example**. A private root `.env.example` is neither required nor included in source exports.

SDK/runtime dependencies are installed separately, not bundled with this source release. Their top-level declarations do not cover every embedded/optional component. Review [third-party notices and unresolved payload terms](THIRD_PARTY_NOTICES.md) before bundling a runtime or providing an external commercial service.

## Verify the model and start

Verify the installed native session, tools, interruption and recovery against your configured model:

```powershell
npm run verify:harness -- --live
```

This explicitly calls the provider and may consume account quota. Use the successful `report.json` path printed by the command:

```powershell
$env:HIVE_CAPABILITY_REPORT = 'path/to/the/successful/report.json'
npm run build
npm start
```

Open [http://127.0.0.1:4367/](http://127.0.0.1:4367/). The service listens on localhost. Reports must match SDK, runtime, `sdk-minimal`, model and tool-policy digest. Missing credentials or an invalid report produce an explicit unavailable state; there is no silent simulated-model fallback.

Optional configuration: `HIVE_PORT`, `HIVE_DATA_DIR`, `HIVE_HARNESS_PYTHON`, `HIVE_ENV_FILE`. Use a short Windows data path because the current native runtime has path-length limits. One coordinator may write each data directory. `npm run dev` starts the frontend development proxy.

## Use the workbench

1. **Chat first.** Discussion and uploading alone create no execution. Explicitly ask for a deliverable when ready.
2. **Provide sources.** Upload/select local files or connect a project. Text/code/CSV support authorized chunked reads; PDFs support outlines, physical pages and continuation. Image-only pages report `needs_ocr`; OCR is not integrated.
3. **Open collaboration at any time.** Teams, sources and pending questions are available before any task. Each work retains all eight inspectors: the live scene, team chat, tasks, members, collaboration requests, sources/outputs, diagnostics and replay. Inspecting another chat's work does not change the send target.
4. **Steer a selected scope.** Viewing work and targeting a new message are separate choices. Multiple active works require a clear control target. Pause, revision and human answers retain receipts.
5. **Review local changes.** Inspect additions/modifications/deletions per copy. Apply main drafts after review and team outputs after acceptance. Writeback rechecks original versions and preserves backups/conflicts.
6. **Manage records.** Rename conversations, move conversations/work to Trash, and restore them. Sources/logs remain. Running and inflight operations must settle before deletion.

Commands use the current OS user's authority. Copies and scoped tools are **not an OS sandbox**. Complete command output is downloadable; uncertain effects are not blindly retried.

Files and storage provides configurable byte limits. Defaults use available space, not a fixed 10 MB cap. Storage, transfer concurrency, disk reserve and bounded model receipts are separate budgets. Original files are not repeated wholesale in every agent prompt.

## Architecture and extension

The stack is Node, SQLite, React/TypeScript and Python DeepSeek Harness. Logical members and native processes are separate. Model/process/tool admission uses shared gates. Domain entities, events and command receipts commit together; original materials and candidates use content-addressed storage.

The [headless embedding example](examples/embedded-core.mjs) uses `Runtime`, `CoreStore`, `VerifierRegistry` and `createExecutionHarness`. Core interfaces do not hard-code a business domain. New tools need scoped handlers/descriptors; verifiers need explicit contracts. A general core does not imply every domain, tool or provider is implemented.

## Validation and limits

```powershell
npm test
npm run build
npm run check:release
npx playwright install chromium
npm run test:ui
```

Deterministic tests/browser fixtures are separate from explicitly invoked live-model checks. Historical experiments retain failed attempts and their request consumption. See the [project workspace guide](docs/en/project-workspace.md), [project validation](docs/en/project-workspace-validation.md), [bilingual documentation index](docs/README.md), [core experiments](docs/en/core-validation.md), [workbench validation](docs/en/v2-validation.md) and [local workspace guide](docs/en/local-workspaces.md).

- Single machine, SQLite single writer; no distributed scheduling/high availability.
- One integrated harness; multi-provider support, built-in web search and OCR remain unfinished.
- Thousand-task/member fixtures do not mean a thousand live model calls. Existing small-task comparisons favored one agent; no universal speedup or unlimited scale is claimed.
- Acceptance proves the registered contract, not arbitrary business completeness. CSV checks cover specified numerical facts; original Node tests cover their assertions.
- Long-duration reliability and broad platform validation remain incomplete. General commands retain same-user authority.

## Rights, contributions and release

[Community permission](COMMUNITY_PERMISSION.md) · [Commercial licensing](COMMERCIAL-LICENSE.md) · [Contributing](CONTRIBUTING.md) · [CLA](CLA.md) · [Security](SECURITY.md) · [Third-party provenance](THIRD_PARTY_NOTICES.md) · [Release procedure](docs/en/releasing.md)

The project repository is [dongtl/hivescope-agent](https://github.com/dongtl/hivescope-agent). `npm run export:source` creates an auditable source-only archive from committed source, excluding credentials, private data, environments, binaries and historical assets with unresolved provenance. The initial public repository is prepared from this clean export, without private development history. The export script itself does not push or publish.

Copyright (c) 2026 [dongtl](https://github.com/dongtl). Third parties and contributors retain their respective rights. No model or library provider endorsement is implied.
