# Interface and model language

[简体中文](../internationalization.md) · [Documentation](../README.md)

One product supports `en` and `zh-CN` through the header's **Language / 语言** selector. Initial choice follows `?lang=`, saved browser preference, then browser language. Unknown languages fall back to English. No new chat or product version is required.

Explicit shared catalogs translate fixed interface strings. Switching does not remount the app: drafts, open forms, selected work and replay cursors remain. User titles/input, original model replies, files, commands, IDs and raw logs are not automatically translated. Known typed system errors/events translate at presentation without changing storage. New default conversation titles follow creation language; explicit titles stay original.

New messages freeze optional `locale` before their first send. Network failure, language switches and retries retain the original language/identity, avoiding changed idempotency digests. Legacy messages without a locale keep that absence. Models receive a default reply-language hint; explicit user language instructions prevail. Team chat and business tasks propagate language separately while retaining native Harness history, without repeatedly appending all chat messages.

Native pickers capture their title language when launched; OS buttons follow OS language. Switching the webpage does not restart an open picker. Dates/clocks use the current interface locale while raw times remain unchanged.

Developers add English keys/Chinese values in `shared/messages.mjs`, call `tr` and subscribe through `useLocale`. Use `systemText` only for fields with known system provenance, never whole snapshots, arbitrary model responses or user input. `shared/system-messages.mjs` is separate. API enums/permissions do not depend on language.

Run `node --test tests/i18n.test.mjs tests/conversation-locale.test.mjs` and `node tests/bilingual-browser.mjs`. Coverage includes catalogs/interpolation, fixed Chinese source strings, legacy digests, retry language, model hints, team chat, selectors, drafts and mobile layout. Browser fixtures do not call real models. Original-language user/model content is intentional, not an untranslated interface label.
