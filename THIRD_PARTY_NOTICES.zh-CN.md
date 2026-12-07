# 第三方权利与来源

[English](THIRD_PARTY_NOTICES.md)

项目社区/商业许可只适用于 dongtl 有权许可的材料。依赖、引文、包含第三方材料的输出和第三方商标不被重新许可。依赖顶层 SPDX 声明不证明所有嵌入负载也使用同一许可证。

## 已记录清单

[third_party/dependencies.json](third_party/dependencies.json) 记录锁定版本、声明许可证、原文件路径和 SHA-256。本次准备包含 224 个 npm 依赖记录、8 个必需的已安装 Python 分发包及 165 份许可/声明原文。安装固定依赖并选定 Python 后，可以用 `npm run audit:licenses` 明确更新；`npm run check:release` 检查已提交声明及锁文件，不调用模型，也不静默重生成审计。

npm 运行依赖包括 Lucide React（ISC，包含 Feather 署名）、React/ReactDOM/scheduler（MIT）、stream-json/stream-chain（BSD-3-Clause）、react-markdown/remark-gfm 及其传递依赖（逐项声明和许可原文见清单）。须保留完整原文，包括 Cole Bemis/Feather 及 Lucide 贡献者声明。工具链还包括 Vite、Rollup 的捆绑声明及 TypeScript 独立的 ThirdPartyNoticeText.txt，不能简化成顶层 MIT/Apache 标签；MPL、Apache、BlueOak 等表达式保留原声明。

必需 Python 分发包包括 DeepSeek Harness SDK/runtime-bin、pydantic/core、annotated-types、typing-inspection、typing_extensions、pypdf，分别记录 MIT、PSF-2.0、BSD 等条款。pip/setuptools 是环境工具，不被写成框架运行依赖。[third_party/licenses](third_party/licenses) 中的许可/声明原文不变，仍各自约束相应材料。

## 原生运行时的待核实范围与条款

`@deepseek-ai/dsh-fs-patch` 固定为 0.2.2-rc.2，通过其公开纯解析接口使用。包元数据声明 MIT，但完整 [LICENSE](third_party/licenses/npm/_deepseek-ai_dsh-fs-patch-0.2.2-rc.2/LICENSE) 还明确标识 OpenAI 部分适用 Apache-2.0，并保留上游修改说明。两套条款及版权声明均按原文归档，peer 依赖单独记录。HiveScope 的社区/商业条款不替代这些上游授权；没有修改已安装的 Harness SDK/runtime 源码。

DeepSeek runtime-bin 顶层声明 MIT，但其[上游声明](third_party/licenses/python/deepseek-harness-runtime-bin-0.2.2rc2/THIRD_PARTY_NOTICES.md) 明确不是完整的原生传递闭包，还包含更广的直接依赖及可选负载披露。

声明涉及 Claude Agent SDK 0.3.263、平台包及 Claude Code 2.1.263，并引用专门的 README/LICENSE 条款。本次已安装分发包的可读许可文件中，没有单独提供这些原文。上游关于权利人允许其分发的表述，不是 dongtl 授予的新许可，也不证明可普遍商用。

上游元数据称 wheel 含原生 CLI、封闭 Node 依赖树及辅助/技能材料；LibreOffice sidecar、CPython/创作库、独立 Node、pnpm 则通过明确调用另行下载。LibreOffice 的 MPL/源码义务披露，不证明每个相关组件已经嵌入当前 wheel；仅凭声明或目录名不能确定实际负载闭包。

**仅含源码的范围：** 本次发布不再分发 `.venv`、node_modules、SDK/运行时可执行文件或可选 sidecar。已读元数据未确立原始源码发布的依赖许可阻断项，但这不是对运行时完整二进制闭包或无条件商用的认证。

**打包或对外商业托管前：** 核实实际分发/使用的组件，取得适用专门条款，保留必要声明和源码提供安排，并获得所需许可。源码检查会报告该待核实事项，不会批准打包/商业运行时范围。HiveScope Agent 的商业授权不能代替上游许可或模型服务商条款。

## 素材与文档

[third_party/assets.json](third_party/assets.json) 区分新生成的夹具截图与来源不完整的历史素材。新公开截图由项目隔离浏览器夹具生成，不含上传的用户文档，只展示界面而不证明真实模型任务成功，并记录实际摘要。

现有设计导出图、Pen 文件和旧截图副本，在所查文件中没有完整作者/底层素材证据。部分能对应生成器名称和尺寸，但不能据此证明文件来源完全相同。它们保留在私有开发目录，不进入干净导出；缺少来源是待核实事项，不被当作侵权结论或所有权证明。

应从核验后的干净导出发布，不直接暴露私有开发历史。本机可读不等于可再分发，不把无许可文档、照片、字体、图标或示例输入加入发布；新增/更新素材须记录来源及授权。

DeepSeek、Claude、Node、React、Lucide 等名称只用于说明依赖或披露，不声称关联、商标注册或背书。清单保留证据和已知缺口，不保证不存在任何可能的权利主张。
