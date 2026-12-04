# Contributing

[简体中文](CONTRIBUTING.zh-CN.md)

HiveScope Agent welcomes reproducible bug reports, documentation, translations, tools and focused fixes. The project is source-available; check LICENSE and COMMUNITY_PERMISSION.md before using or distributing it. Contributions do not automatically grant a contributor rights to offer an external commercial product.

## Before changing code

Read README.md and docs/README.md. Use an isolated data directory and generated fixtures. Do not commit credentials, native histories, user documents, database files, private screenshots, proprietary code or material you cannot license. A real local file used to test an importer is not automatically a redistributable test fixture.

Use Node24 and the Python environment in requirements.txt. Run `npm ci`, install the pinned Python dependencies, then run `npm test` and `npm run build`. `npm run test:ui` uses Playwright and isolated fixtures after `npx playwright install chromium`. Live-provider checks require explicit invocation and personal credentials; they are not a requirement for an ordinary documentation change. Never put a key in a test or issue.

Keep protocol values, material digests and stored user/model content independent of locale. Fixed interface text belongs in shared catalogs. Add both translations and keep interpolation placeholders identical. A UI language change must not reset drafts or change a retry's original optional locale. Run the i18n checks when changing UI copy.

For a bug fix, include a regression for the observable failure. Keep permission, version, stop-confirmation and verification checks intact. Do not relax tests, budgets or authorization to make a demonstration pass. Explain which tests were run and which were not.

## Contributor rights and commercial sublicensing

Before a code/document/asset contribution is merged, its author must explicitly accept [CLA.md](CLA.md), version 1.0, in the pull request. The CLA preserves the contributor's ownership and gives dongtl the stated rights to distribute and sublicense the contribution, including commercially. A normal sign-off or submitting a PR alone is not a substitute for the explicit grant. A maintainer must record acceptance; there is no claim that a CLA bot or legal verification service is configured.

Include this statement using your own identity/account, and identify the covered commits:

> I have read the HiveScope Agent Contributor License Agreement version 1.0 in CLA.md and agree to it for the contribution and commits identified in this pull request. I am entitled to make these grants.

List copied/adapted third-party portions, their sources, licenses, copyright notices and modifications. Do not sign for an employer or another author unless authorized. Contributions with unresolved ownership or incompatible terms cannot be merged under an assumed grant. Maintainer approval of a feature is not proof of rights clearance.

## Pull requests and reports

Describe the concrete problem and resulting behavior, include a minimal reproduction, and state verification. Use synthetic data and redact secrets before sharing logs. Screenshots must be generated from data you may publish. Security vulnerabilities use SECURITY.md rather than public issue details. The release process is documented separately; no helper automatically pushes, publishes or rewrites history.
