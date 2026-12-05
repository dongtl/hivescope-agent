# Harness 能力验证

## 集成边界

HiveScope 使用官方 SDK/runtime，不修改其发行包底层源码。2026-12-05 核对安装的 0.2.2rc2 发行 RECORD，SDK 的 11 个文件和运行时的 13 个文件摘要均一致。后续能力接入应采用官方 profile、插件和公开接口，不通过自行缩减或重写原生功能替代完整集成。

当前 V2 对话和工作者使用官方完整 `sdk` profile。原生权限预设、一次性审批与用户提问已通过公开 SDK 和插件接口接入对话，保留原生工具。具体行为、原生子智能体策略及 Windows 沙箱边界见[权限与审批指南](permissions.zh-CN.md)。2026-12-05，完整 profile 使用真实配置服务商通过六项能力门禁，实际请求 14 次，预算 16 次。

[English](en/harness-capabilities.md) · [文档索引](README.md)

2026-12-02，M0 使用已配置的 DeepSeek 服务通过真实验证：实际请求 13 次，预算 16 次。这是适配器阶段的历史记录；当时尚未完成产品迁移，后续多团队内核由 M1 验收。

安装的 SDK/runtime 均为 0.2.2rc2。`scripts/probe-harness.py` 检查公开签名及安装源码；`--initialize` 会启动隔离原生运行时并检查工作目录 RPC，不调用模型。探针使用虚构凭据和不可达本地端点，不使用项目凭据。

V1 保持 `sdk-minimal`、每次尝试独立 home、每次返回 JSON 的原实现。V2 现通过公开组合补丁使用完整 `sdk` profile，不修改全局 profile 或 SDK 包；回退时关闭 V2 桥，继续使用原 V1 配置。

上游 [SDK 指南](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/python-sdk.md) 介绍 profile 补丁和持久会话；[minimal bundle](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/bundle/sdk-minimal/cordis.patch.yml) 原有完整访问的持久 shell，工作目录本身不是文件访问边界。历史 M0 曾禁用它，只声明范围工具；当前 V2 保留原生工具，通过官方权限和公开授权钩子管理。候选集成使用内置 [MCP 客户端](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/mcp/mcp-client/README.md)。实际支持由安装版本的观察配置、工具清单和收据决定，不能只看上游文档。

## 已实现的边界

V2 使用绑定 activation、带认证的本地 MCP 端点。认证令牌和追踪编号独立。打开操作单飞，返回引用是副本；持久化前核对原生身份、profile 和版本收据。重复输入 ID 在重开后仍拒绝。意外退出会关闭端点、停止工具、保留未知效果，并等待确认原生停止后才允许重连。

历史 M0 minimal-profile 测试在范围补丁后仅声明获授权的 `mcp__hive__*` 工具，当时禁用了持久 shell、原生图片/文件工具和 `tool-working-directory`。当前 V2 的完整 SDK 组合不再应用这些禁用项。最后一项存在于 [0.2.2-rc.2 bundle](https://github.com/deepseek-ai/deepseek-harness/blob/ddac96760b6edf8fa0fe17cbdcf0b512f4c12b2c/packages/bundle/sdk-minimal/cordis.patch.yml)，较新 master 已删除；V1 配置与 SDK 安装保持原样。后续本地工作区功能在这些适配器边界上另行增加范围授权工具，见 [本地工作区](local-workspaces.md)。

安装协议没有 session-interrupt 方法。每个桥只拥有一个 activation，取消通过原生 `shutdown` RPC，并按 SDK 要求的 `response_model` 验证空结果；等待原生拆除及所属检查器取消。检查点关闭并刷写原生状态；继续时恢复原 ID/home。无法确认停止时记录 `unknown`，工具效果仍可能单独等待核实。

原生集成测试使用本地固定应答模型服务器、真实 Harness、范围文件写入与真实检查进程，覆盖工具清单、两轮连续、进程重启历史恢复、中断和同会话继续。公开活动只接收通知类型/序号元数据，不复制提示、推理或凭据。固定应答证明协议行为，真实模型证据单列。

源材料只读；候选写入重查规范路径，拒绝遍历、junction 和悬空链接。检查命令预登记且不继承模型凭据。稳定操作 ID 去重；只有 started 而无终态的收据返回未知，不重跑。这是可信本机工作的应用控制，不是 OS 沙箱或恶意代码隔离。

Windows 原生测试需要宿主执行权限。受限基线无法加载 `node-addon-require-builtin-win32-x64-msvc` 及使用 loopback；相同源码在正常宿主权限下通过 34/34。这只是环境限制，不是源码修复，也不算 M0 能力成功。

| 必须通过的门槛 | 实际证据 |
| --- | --- |
| 同原生会话两轮真实工具操作 | CSV 读取并生成汇总，sum 42/count 3 |
| 独立检查 | 登记 Node 检查器实际退出 0 并捕获输出 |
| 范围工具及结构化委派 | 实际提案；只读源、遍历、junction、悬空链接均检查 |
| 在途停止与继续 | 检查器实际启动，原生停止确认，PID 已消失；不确定效果保留 |
| 原生持久会话恢复 | 原 ID/home，重启后取回首轮随机标记，没有重发标记 |
| 旧提交围栏 | 旧 fence 拒绝，新输入得到 sum 60/count 4 并正式提交 |

审阅后真实复验报告 `data/qa/m0/live-2026-12-02T09-45-35.325Z-82f84554/report.json` 再次通过六门槛，13 次请求。一个被中断检查器绑定到持久未知收据；写入已发生但终态丢失的恢复不会再次执行写入。公开摘要不含端点认证令牌。较早 13 次运行也保留；其中过期 MCP 追踪令牌已脱敏，因此摘要仍对应原始线缆字节。

受控数据检验适配器，不把“登记委派”说成实际运行了第二名工作者。多团队与原子发布由后续 M1 验收；未知 token 用量或价格不估算。原始 QA 目录不包含在公开源码包。
