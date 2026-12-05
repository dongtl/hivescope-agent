# Harness capability evidence

## Integration boundary

HiveScope uses the official SDK/runtime without editing their distributed source. On 2026-12-05, installation RECORD checks matched all 11 hashed SDK files and 13 hashed runtime files for 0.2.2rc2. Further integration should use official profiles, plugins and public interfaces rather than reducing or reimplementing native capabilities.

Current V2 conversations and workers use the official full `sdk` profile. Native permission presets, one-operation approval requests and user questions are connected to the conversation UI through public SDK interfaces and plugin hooks. Native tools remain installed and enabled. See the [permission and approval guide](permissions.md) for exact semantics, native child behavior and Windows sandbox limits.

[简体中文](../harness-capabilities.md) · [Documentation](../README.md)

Historical M0 live validation passed on 2026-12-02 with the configured DeepSeek service: 13 actual model requests within a cap of 16. This is historical adapter-stage evidence. The full SDK configuration passed a new six-gate configured-provider probe on 2026-12-05 using 14 requests within a cap of 16.

The installed SDK and runtime are both 0.2.2rc 2. `scripts/probe-harness.py` inspects installed public signatures and source; `--initialize` additionally launches an isolated native runtime and checks a working-directory RPC without making a model request. The probe uses a dummy credential and an unreachable local endpoint, never the project credential.

The V1 bridge remains unchanged: `sdk-minimal`, a new attempt home, JSON result per attempt. The V2 default now uses the full `sdk` profile through its own public composition patch. Rollback is to close the V2 bridge and continue V1 with its existing configuration; no global profiles or SDK packages are edited.

The upstream [SDK guide](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/python-sdk.md) describes profile patches and native persistence. The [minimal bundle](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/bundle/sdk-minimal/cordis.patch.yml) contains a full-access persistent shell. Its working directory is not a file-access boundary. Historical M0 disabled these tools; the current full profile retains them and uses native permission policy plus public HiveScope authorization hooks.

Candidate tool integration is the built-in [MCP client](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/mcp/mcp-client/README.md). Upstream documentation is guidance; the installed runtime's observed configuration, advertised tools and receipts determine support.

## Implemented adapter boundary

The V2 adapter uses an activation-bound, authenticated local MCP tools endpoint. Authentication and tracing IDs are independent. Opening an activation is single-flight, references returned to callers are copies, and native identity/profile/version receipts are checked before persistence. Duplicate input IDs are durably rejected across reopening. Unexpected exits close the MCP endpoint, stop its tools, retain unknown effects and require confirmed native termination before reconnecting.

In the historical M0 minimal-profile fixture, the runtime was observed to advertise only granted `mcp__hive__*` tools after applying the scoped patch. Those historical fixtures disabled persistent shells, native image/file tools and `tool-working-directory`; the current V2 full SDK composition does not. The last row exists in the [0.2.2-rc.2 bundle](https://github.com/deepseek-ai/deepseek-harness/blob/ddac96760b6edf8fa0fe17cbdcf0b512f4c12b2c/packages/bundle/sdk-minimal/cordis.patch.yml), even though the newer master no longer includes it. V1 profiles and SDK installation were not changed.

There is no session-interrupt method in the installed SDK protocol. One bridge owns one activation, so cancellation uses the existing native `shutdown` RPC and validates its empty result with the SDK's required `response_model`. It waits for native teardown and owned verifier cancellation. A checkpoint closes/flushed the native runtime; continuation restores the original native ID and home. An unconfirmed stop is `unknown`, and tool effects may separately require reconciliation.

Native integration tests use a local fixed-response model server, the real installed Harness, real scoped file writes and verifier processes. They verify the advertised tool inventory, two-turn continuity, process restart/history restoration, in-flight interruption and same-session continuation. Native notifications are forwarded as event-type/sequence metadata only; prompts, reasoning and credentials are not copied into public activity. Fixed-response tests establish protocol behavior; the separate live acceptance results are recorded below.

Source grants are read-only; candidate writes recheck canonical paths and reject traversal, junctions and dangling links. Verifier commands are pre-registered and run without model credentials. Receipts deduplicate stable operation IDs; a prior started record with no terminal receipt returns unknown rather than rerunning. These are application controls for trusted local work, not an OS sandbox or malicious-code isolation.

Native executable tests need host execution permissions on this Windows environment. A restricted baseline failed loading `node-addon-require-builtin-win32-x64-msvc` and loopback networking. The unchanged full baseline passed 34/34 under normal host permissions. This is an execution-environment limitation, not a source fix or a successful M0 capability gate.

| Required gate | Current evidence |
| --- | --- |
| Same native session, two real file/tool turns | Pass: real CSV read and summary file, total 42/count 3 |
| Independent verifier executes | Pass: registered Node verifier, actual exit 0 and captured output |
| Scoped tools and structured delegation | Pass: actual proposal; read-only source, traversal, junction and dangling-link denial |
| In-flight interruption and continuation | Pass: verifier really started, native stop confirmed, PID no longer alive; uncertain effects remain explicit |
| Native persisted-session restoration | Pass: original ID/home; random first-turn marker recovered after restart without retransmission |
| Stale submission fenced | Pass: old fence rejected, revised input produced total 60/count 4 and valid new submission |

Post-review live evidence: `data/qa/m0/live-2026-12-02T09-45-35.325Z-82f84554/report.json`: six gates passed again, 13 requests, one interrupted verifier bound to its durable unknown receipt, and a written-file/lost-terminal-receipt recovery test did not replay the write. Public evidence contains no endpoint authentication token. The earlier 13-request run remains historical evidence; expired MCP trace tokens in its records have been sanitized, so its request digests refer to the original wire bytes.

The controlled dataset checks the adapter boundary; registered delegation here does not claim a second worker was run. Multi-team execution and atomic publication remain M1 acceptance criteria. Unknown token usage and currency cost are not estimated.
