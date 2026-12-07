# 嵌入式 Harness 接入

[English](en/embedded.md) · [文档索引](README.md)

`examples/embedded-core.mjs` 的 `createEmbeddedHive` 与网页执行器使用同一个 `harnessBoundary`。默认是官方 `sdk` 完整 profile，不替换或修改 Harness 底层；原生文件、命令、联网、子代理与后台任务继续由官方运行时提供。具体工具目录取决于已安装版本及 provider。0.2.2rc2 原始默认目录没有直接暴露 apply_patch；完整应用组合通过官方公开的 `tool-fs.applyPatch:true` 配置启用它，并用同版本官方解析器检查全部目标路径。实际 SDK 固定响应测试核对了 `input` schema、补丁执行、只读来源拒绝和独立发布。最小兼容 profile 保持其原有目录。

传入 `dataDir`、`definitions`、`modelSlots` 和可选 `config`。`config.permissions:false` 是显式兼容最小 profile 的选择，需要匹配的能力报告；默认不会退回最小配置。能力报告的 profile 与创建、恢复得到的实际 session 的 profile/SDK/runtime 版本逐一核对。不匹配时在输入前停止，正常关闭已打开的会话并释放名额；不能确认关闭时仍须核实。

审批主机通过 `permissions:{mode:'embedded',provider}` 指定。网页组合显式使用 `mode:'conversation'`；conversationId 的存在不决定审批入口。provider 可以提供以下回调：

| 回调 | 契约 |
| --- | --- |
| `state(owner)` | 同步返回 `{preset,revision}`；权限改变必须增加非负整数 revision |
| `request(context,request,{signal})` | 返回 `{outcome:'allowed-once'|'rejected'|'cancelled'}`，原始 operation ID、工具和参数在 request 中 |
| `question(context,request,{signal})` | 返回 `{cancelled:true}` 或与原始问题 ID/选项相符的 `{answers}` |
| `authorize(context,call,outerDecision)` | 可以收紧权限；不能覆盖外层范围拒绝或把必须审批改成直接允许 |
| `catalog` / `applied` / `delivered` | 观察官方目录、已确认配置、原始决策送达回执 |

未提供 request/question 时，分别明确拒绝、取消。回调必须响应 signal；框架同时会停止等待取消或超时的回调，迟到答复不会形成授权。审批等待延长当前 lease，重复审批 ID 不会重新发放一次性授权。默认审批等待一小时，可通过 `config.approvalTimeoutMs` 明确配置。

工作 fence、来源固定版本、只读角色及原生 effect 收据不依赖网页。team_chat、discussion、discussion_summary、project_coordination 的原生写入与命令始终受只读限制；宿主选择完全访问也不能覆盖。主对话的网页权限流程保留。所有入口共享现有模型名额，完整 SDK 按真实请求计数，不再额外占一个整回合名额。注册工作、原生命令成功和模型文字都不构成交付，仍须经过候选稿、独立验收与发布。

使用单机可信宿主模型；这些应用范围检查不是操作系统沙箱。配置回调和验收器属于受信任的服务端代码。本地固定响应 SDK 测试与真实模型质量、生产并发能力分开记录。


## 主对话工作意图与收据

会话消息接口可以额外传入 `workIntent`：`{schemaVersion:1,kind:'chat'}` 明确只聊天；`{schemaVersion:1,kind:'work',action:'start'|'resume'|'revise',executionId?:string}` 明确工作操作。start 不带意图内 executionId；resume/revise 可绑定本对话的已有工作。它由受信任的宿主提供，不从附件或模型文字推断。普通聊天入口不需要选择模式、填写团队数；未传该字段的旧请求保持原摘要与行为，旧 `newWork:true` 继续兼容工作与只读团队讨论。

`message.routingReceipt` 区分 requested、registered、needs_clarification、not_registered、failed、blocked。登记依据是原消息实际提交的领域命令收据、所属对话和工作身份；模型声称完成、消息标记、原生工具成功都不能替代它。明确工作请求未登记时保留原输入并给出重试结果；前端重试传回原 clientId、workIntent 和语言，不覆盖新草稿。明确工作回合由主助手协调登记，实施工具保留在工作者一侧；普通聊天的工具保留。

重启会从领域收据重建状态；原消息重试只交回它确实拥有的工作。暂停、取消、不确定副作用和独立人工 hold 仍按原控制机制处理。registered 仅表示操作已登记，不表示已交付；候选稿、独立验收、发布及原目录写回仍各有收据。此契约不声称能够完美判定所有自然语言意图。
