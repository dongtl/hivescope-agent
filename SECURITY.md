# Security policy

[简体中文](SECURITY.zh-CN.md)

HiveScope Agent is an early local application. It listens on localhost and has no claim of safe multi-tenant hosting or an OS sandbox. Do not expose its port publicly as an authenticated service: a web origin check is not user authentication.

Report vulnerabilities privately through GitHub private vulnerability reporting **if [dongtl/hivescope-agent](https://github.com/dongtl/hivescope-agent) has it enabled**, or a private contact method actually listed by [dongtl](https://github.com/dongtl). No dedicated security email or guaranteed response SLA is declared. Do not put exploit details, credentials, private user documents or native session files in public issues. If no private channel is available, a public request for a private contact should contain no sensitive detail.

Useful reports include the commit/version, platform, minimal generated reproduction, expected/observed behavior and whether source scope, process ownership, local-origin enforcement or candidate verification was bypassed. Preserve evidence, but redact secrets before sharing it. Do not test against other people's services or files.

Commands authorized for a project run as the current OS user. Local copies do not contain arbitrary shell effects. Default exclusions reduce accidental disclosure; they are not a guarantee against every secret file. Treat unknown command effects and unconfirmed process stops as unresolved until reviewed.

Runtime/model dependencies have independent terms and update cycles. The source release omits their binaries. Copyright/provenance concerns may use the maintainer's actual contact methods as well; include the affected path, rights claim and source without publicly sharing private documents. Notices and audit records do not constitute a guarantee of non-infringement.
