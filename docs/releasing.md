# 发布源码包

[English](en/releasing.md) · [文档索引](README.md)

本项目为**源码可用**：PolyForm Noncommercial 1.0.0 原文，加独立内部使用许可。个人及公司内部自用免费；对外商业产品/服务需另行书面授权，基础许可已有授权不被额外许可撤销。具体以许可文件为准，不称 OSI 开源。

## 发布前

1. 确认 `dongtl` 署名、第三方来源和贡献者授权。外部贡献须保留明确 CLA 同意记录；普通 PR 或 sign-off 不自动授权商业再许可。
2. `npm ci`，按 `requirements.txt` 安装 Python 依赖。变更依赖后运行 `npm run audit:licenses` 并审阅库存差异/完整原文；审计不需要模型凭据。
3. 运行 `npm test`、`npm run build`、`npm run check:release`，安装测试浏览器后运行 `npm run test:ui`。CI 已配置，不把未执行的远程 CI 说成通过。
4. 检查中英文指南和界面；保留用户/模型原文。公开截图仅使用隔离夹具，通过 `third_party/assets.json` 记录生成器和 SHA-256，不把截图当成真实推理或性能证据。
5. 提交拟发布源码。保留本机 `.env`、数据、原始 Git 历史和所有用户文件；不要将它们作为发布材料。

## 导出及复核

`npm run export:source` 要求已跟踪改动全部提交，通过 Git archive 从 HEAD 导出，再解析实际 tar 条目进行范围与发布检查，生成 `data/releases/HiveScope-source-<commit>-<time>.tar.gz` 及逐文件摘要清单。只写新文件，不覆盖已有包，不执行推送。

包排除 `.git`、`.env*`、数据、运行时/依赖目录、构建产物、私有开发计划、Pen 和来源尚未确认的旧图片。`config/env.example` 是唯一推荐的已跟踪环境模板。历史素材仍保存在私有项目，不据路径推断作者或侵权。

在新目录解压，核对清单，再 `npm ci`、`npm test`、构建和发布检查。项目仓库为 [dongtl/hivescope-agent](https://github.com/dongtl/hivescope-agent)，首次发布从**净化源码**准备，不推送原私有开发历史。后续上传须保留已有公开提交并快进推送，不以新的快照强推覆盖公开历史。仓库上传/发版属于独立操作，导出脚本不代办。

源码检查验证许可摘要、库存、指南链接、截图来源和强特征敏感模式。它只读可发布源码，不读取实际环境、用户数据或运行时 profile；模式扫描不等于完整秘密或历史审计。

## 不能由该检查认证的内容

SDK/runtime 按独立依赖安装，不随源码包捆绑。原生 payload 的部分独立条款未完整取得，见第三方声明。源码包通过不代表捆绑二进制或商业托管已清权；商业授权也只能覆盖我们有权授权的代码。尚未验证跨平台原生执行、长期耐久、任意格式解析或普遍蜂群加速。
