# 贡献指南

[English](CONTRIBUTING.md)

欢迎可复现的问题报告、文档、翻译、工具和聚焦的修复。本项目采用源码可用授权；使用或分发前先阅读 LICENSE 和 COMMUNITY_PERMISSION.md。贡献本身不会自动授予贡献者对外提供商业产品的权利。

## 修改前

阅读 README.zh-CN.md 与 docs/README.md。使用隔离数据目录和生成的夹具，不提交凭据、原生历史、用户文档、数据库、私有截图、专有代码或无权许可的材料。用于测试导入的本地文件，不自动成为可以再分发的测试资料。

使用 Node24 和 requirements.txt 中的 Python 环境。运行 `npm ci`、安装固定的 Python 依赖，再执行 `npm test`、`npm run build`。通过 `npx playwright install chromium` 安装浏览器后，`npm run test:ui` 使用隔离夹具。真实服务商验证须明确调用并使用个人凭据，普通文档修改不要求真实调用。不得把 Key 放入测试或 Issue。

协议值、资料摘要和已存用户/模型原文不能依赖界面语言。固定文字进入共享词库，补齐两种译文并保持插值参数一致。切换语言不能重置草稿，不能改变重试消息原有的可选语言字段。修改界面文字时运行国际化检查。

修复应有针对实际失败的回归。保留权限、版本、停止确认与验收校验，不通过放松测试、预算或授权来让演示通过。明确说明哪些检查已运行、哪些未运行。

## 贡献权利与商业再许可

代码、文档、素材合并前，作者需要在 Pull Request 中明确接受 [CLA.md](CLA.md) 1.0 版。CLA 保留贡献者的所有权，同时授予 dongtl 约定的分发及再许可权，包括商业许可。普通签名或提交 PR 本身不能替代这项明确授权。维护者须记录接受情况，项目不假称已经配置 CLA 机器人或法律核验服务。

请使用本人的身份/账户，注明覆盖的提交，并填写：

> I have read the HiveScope Agent Contributor License Agreement version 1.0 in CLA.md and agree to it for the contribution and commits identified in this pull request. I am entitled to make these grants.

即：已阅读并同意 CLA.md 的 1.0 版，适用于本 PR 指定的贡献和提交，并有权作出其中授权。

列出复制或改编的第三方部分、来源、许可证、版权声明和修改。未经授权，不得代表雇主或其他作者签署。权属未清或条款不兼容的贡献不能按假定授权合并；功能通过维护者审核，不等于版权已经核实。

## PR 与问题报告

说明具体问题和修改后的行为，提供最小复现与验证结果。使用合成资料，分享日志前脱敏；截图中的内容必须有权公开。安全问题按照 SECURITY.md 处理，不在公开 Issue 发布漏洞细节。发布另有流程说明，工具不会自动推送、发布或重写历史。
