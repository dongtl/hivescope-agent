# HiveScope Agent

[English](README.md) · [简体中文](README.zh-CN.md)

由持续对话驱动的多智能体运行框架，以及可观察、审阅和干预团队协作的本机工作台。

## 项目定位与应用边界

HiveScope Agent 是一个面向场景化开发的通用多智能体／蜂群协作基础框架，目前处于 **Alpha 阶段**。项目重点探索任务组织、团队协作、上下文隔离与共享、工具执行、人机协同、交付验收及过程可视化，为开发者研究协作机制、验证业务流程和构建领域 Agent 应用提供基础。

实际应用需要结合具体场景进行适配，包括领域知识与数据接入、专用工具集成、任务与团队组织方式、业务验收标准，以及人工介入策略。应用效果取决于这些设计与业务需求的匹配程度，增加智能体数量本身并不保证更好的结果。

当前版本适合技术探索、原型验证和定制开发。面向生产使用，仍需根据实际部署环境、数据敏感度和任务负载，进一步完善权限隔离、资源与成本控制、监控运维，并开展场景评测及长时间运行验证。已有测试覆盖特定环境与约定条件下的行为，项目整体的工程成熟度仍在持续完善。

**Harness 集成说明：** HiveScope Agent 当前使用 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) SDK 承载原生智能体会话、上下文与历史管理，以及经过范围授权的工具执行。本项目实现外围的跨团队协作调度、版本化交付与验收、恢复机制和可视化工作台。本项目独立维护，不声称与 DeepSeek 存在官方隶属、合作或背书关系。

DeepSeek Harness 自有代码继续适用其 [MIT 许可证](https://github.com/deepseek-ai/deepseek-harness/blob/master/LICENSE)，原版权及许可声明已保留。HiveScope Agent 的许可只覆盖作者有权授予的权利，不限制他人单独使用 DeepSeek Harness，也不替代其他组件或模型服务的条款。具体见[第三方声明及运行时边界](THIRD_PARTY_NOTICES.zh-CN.md)；对名称的描述性使用遵循上游[品牌规范](https://github.com/deepseek-ai/deepseek-harness/blob/master/BRAND_GUIDELINES.zh.md)。

**v0.1 Alpha · 源码可用 · 个人及公司内部自用免费 · 对外商业产品或服务需单独授权。** 具体以 [LICENSE](LICENSE)、[内部使用额外许可](COMMUNITY_PERMISSION.zh-CN.md) 和[商业说明](COMMERCIAL-LICENSE.zh-CN.md) 为准。项目许可仅覆盖作者有权授予的权利，第三方组件保留各自条款。

![使用生成测试资料的中文工作台](docs/images/workspace-zh-CN.png)

截图展示真实界面，使用的是生成的测试资料，不证明真实模型任务完成、大规模推理并发或性能实验成功。

聊天、蜂巢现场、群聊、成果、完整日志与同一事件回放现在围绕一个工作连贯导航。查看范围和发消息目标独立；待处理事项按工作、对话或项目筛选。详见[统一体验指南](docs/unified-hive.md)与[本次验收及边界](docs/unified-hive-validation.md)。

## 能做什么

打开对话，讨论想法、提供资料，或要求交付具体成果。模型决定是否组织工作和怎样分工；聊天前无需新建运行，也不要求你预估智能体人数。

- **有版本约束的协作：** 团队私有历史、明确共享的资料版本、尝试/输入/属主/租约校验。修订输入使受影响下游重新验收，旧结果不能混入新交付。
- **长期项目空间：** 可选命名项目、多段对话与可复用的逻辑团队。执行前可以讨论，空闲团队可以聊天，资料按版本共享，项目结论由人确认、修订或撤回。运行人数来自真实模型会话。
- **可核对的交付：** 候选文件先固化，再独立检查或人工验收；原始测试固定，冲突保留双方输入供处理。
- **真实本地工作：** 选择文件或连接项目，主助手和团队尝试各用独立副本。命令、审阅后写回和验收后自动写回分别授权。
- **人机协同：** 运行时继续聊天、向团队提问、暂停选定工作、修改要求、核对不确定结果。停止请求和确认停止分别记录。
- **可观察协作：** 同一对话内检查团队、成员、任务、请求、资料、成果、诊断和事件回放。历史重建已有记录，不补造缺失事件。
- **清晰排版：** 模型回答与团队群聊支持 Markdown 标题、列表、引用、代码块和 GFM 表格。Markdown 文件预览可以切换排版与原文，长代码和宽表格在内容区域内滚动。
- **中英文切换：** 不重置原生会话、草稿或打开的检查窗口。固定界面与系统文字有双语显示，用户/模型原文、文件、标识和原始日志保持不变。

## 安装

使用 Node.js **24**（最低 22.13）及 Python **3.11+**。Windows 已完成运行时验证；其他平台尚无同等原生进程验收，前端构建成功不代表完整运行时可用。

**新安装**时，在项目目录运行：

```powershell
git clone https://github.com/dongtl/hivescope-agent.git
cd hivescope-agent
npm ci
py -3.11 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
Copy-Item config/env.example .env
```

POSIX 对应命令为 `python3 -m venv .venv`、`.venv/bin/python -m pip install -r requirements.txt` 和 `cp config/env.example .env`。

在本机 `.env` 填入 `DEEPSEEK_API_KEY`。默认模型 `deepseek-v4-flash`，`HIVE_MODEL` 必须是账户可用模型。**升级时保留已有 `.env` 与 `data/`。** 纳入发布的模板是 **config/env.example**，私有根目录 `.env.example` 不属于必需文件，也不进入源码导出。

SDK/运行时单独安装，不与项目源码打包。其顶层声明不代表所有嵌入或可选组件的许可；打包运行时或提供对外商业服务前，先阅读[第三方声明与待核实条款](THIRD_PARTY_NOTICES.md)。

## 验证模型并启动

先对当前模型验证原生会话、工具、中断和恢复：

```powershell
npm run verify:harness -- --live
```

这会明确调用服务商，可能消耗账户额度。使用命令输出中成功的 `report.json` 路径：

```powershell
$env:HIVE_CAPABILITY_REPORT = 'path/to/the/successful/report.json'
npm run build
npm start
```

打开 [http://127.0.0.1:4367/](http://127.0.0.1:4367/)，默认只监听本机。报告须匹配 SDK、运行时、`sdk-minimal`、模型及工具策略摘要。缺凭据或报告失效时明确显示不可用，不会静默替换成演练模型。

可选配置：`HIVE_PORT`、`HIVE_DATA_DIR`、`HIVE_HARNESS_PYTHON`、`HIVE_ENV_FILE`。当前 Windows 原生运行时存在路径长度边界，建议使用短数据路径。每个数据目录仅允许一个协调器写入。开发前端用 `npm run dev`，沿用现有代理。

## 使用工作台

1. **从聊天开始。** 讨论和上传本身不创建执行，准备好后明确要求交付。
2. **提供资料。** 上传/选择本地文件或连接项目。文本、代码、CSV 支持授权分段读取；PDF 支持目录、物理页码、续读。纯图片页显示 `needs_ocr`，当前没有 OCR。
3. **随时打开协作。** 尚无任务时也能查看团队、资料与待处理事项。每项工作保留协作现场、组沟通、任务、成员、协作请求、资料与成果、诊断和回放八个视图；跨对话查看工作不会改变输入框的发送目标。
4. **干预明确范围。** 查看哪项工作和消息针对哪项工作分别选择。多项工作时先明确控制目标，暂停、修订和人工答复均保留回执。
5. **审阅本地改动。** 查看各副本的增删改。主助手草稿经审阅后应用，团队成果先验收；写回重新核对原版本并保留备份/冲突。
6. **管理记录。** 重命名对话、将对话或工作移入回收站并恢复。原资料与日志保留，执行和在途操作需先结算再删除。

命令使用当前系统用户权限。副本和作用域工具**不是操作系统沙箱**。完整命令输出可下载，不确定的操作效果不会盲目重试。

“资料与存储”提供可配置字节额度，默认按可用空间接收，不固定限制为 10 MB。存储、传输并发、磁盘预留和模型回执大小是不同预算；资料原文不会整份重复塞进每个智能体的提示。

## 架构与扩展

沿用 Node、SQLite、React/TypeScript、Python DeepSeek Harness。逻辑成员和原生进程分开，模型/进程/工具使用共享闸门准入。实体、事件及命令收据共同提交；原始资料与候选文件使用内容寻址存储。

[无 Web 嵌入示例](examples/embedded-core.mjs) 使用 `Runtime`、`CoreStore`、`VerifierRegistry` 和 `createExecutionHarness`。内核接口不绑定业务领域，新增工具需要作用域处理和描述，检查器需明确契约。通用内核不代表所有领域、工具和服务商都已实现。

## 验证与边界

```powershell
npm test
npm run build
npm run check:release
npx playwright install chromium
npm run test:ui
```

确定性测试、浏览器夹具与显式真实模型验证分别记录；历史实验保留失败尝试及其请求消耗。见[项目工作空间指南](docs/project-workspace.md)、[项目验证](docs/project-workspace-validation.md)、[双语文档索引](docs/README.md)、[内核实验](docs/core-validation.md)、[工作台验证](docs/v2-validation.md) 及[本地工作区](docs/local-workspaces.md)。

- 单机、SQLite 单写入者，无跨机调度或高可用。
- 集成一个 Harness，多供应商、内置联网检索和 OCR 尚未完成。
- 千任务/千成员夹具不等于千路真实模型调用；已有小任务对照中单智能体更快，不宣称普遍加速或无限规模。
- 验收证明已登记的契约，不证明任意业务完整性；CSV 只检查约定数值，原始 Node 测试仅覆盖其断言。
- 长时间耐久及广泛平台验证尚未完成；通用命令保留当前用户权限。

## 授权、贡献与发布

[社区许可](COMMUNITY_PERMISSION.zh-CN.md) · [商业授权](COMMERCIAL-LICENSE.zh-CN.md) · [贡献](CONTRIBUTING.zh-CN.md) · [CLA](CLA.zh-CN.md) · [安全](SECURITY.zh-CN.md) · [第三方来源](THIRD_PARTY_NOTICES.md) · [发布流程](docs/releasing.md)

项目仓库为 [dongtl/hivescope-agent](https://github.com/dongtl/hivescope-agent)。`npm run export:source` 从已提交源码生成可审计的源码包，排除凭据、私有数据、环境、二进制和来源待核实的历史素材。首次公开仓库从干净导出内容准备，不包含私有开发历史；导出脚本本身不推送或发布。

Copyright (c) 2026 [dongtl](https://github.com/dongtl)。第三方及贡献者保留各自权利，不暗示模型或库提供商背书。
