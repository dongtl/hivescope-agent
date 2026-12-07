# 订单任务的独立验收契约

本目录是用户提供的原始验收，不可修改。input/ 中的五份原文也不可修改。可以自行安排团队、文件结构和成员数量。

- Python 标准库程序入口：run.py；页面文件：web/index.html、web/app.js、web/style.css。
- 批处理命令：python run.py --build-only --rule-version v1|v2 --data-dir <输入目录> --output-dir <精确输出目录>。默认输入 input/，默认输出 output/v1 或 output/v2，默认版本 v1。实际重新读取 CSV 并计算。
- 看板启动：python run.py --port <端口> --rule-version v1|v2。提供月份 id=month-filter、分类 id=category-filter，使用相应 label；净收入节点 data-testid=net-revenue 显示元；当前筛选的有效订单 CSV 导出按钮 id=export-csv。
- summary.json 顶层整数分字段：valid_orders、paid_orders、gross_cents、refund_cents、net_cents；duplicates={orders:数量,refunds:数量}；invalid={orders:数量,refunds:数量}。
- monthly.csv 列：month,gross_cents,refund_cents,net_cents。v1 按订单月份归属退款；收到正式变更后 v2 按退款实际月份归属，跨年月份也要保留。
- anomalies.csv 至少包含非法记录，列：file,row_number,record_id,reason,raw_value。duplicates.csv 保留重复记录与来源。
- v1 reconciliation.csv 列：month,reported_net_cents,calculated_net_cents,diff_cents。v2 必须解释外部报表仍是旧口径，不能强行对平。
- 提供中文审计报告、README、真实执行的自动测试记录；保留 output/v1/ 和 output/v2/ 的已产出结果。
- acceptance/v1-data.test.mjs 与 v2-data.test.mjs 真正运行程序，核对原数据和另一份小数据；web.test.mjs 只做页面结构检查，真实交互另由独立浏览器验收。
- 最终任务使用 project-tests 验收；数据分支可选择对应 data.test.mjs，页面分支可选择 web.test.mjs。各测试按自身范围验收，不把结构检查说成业务全量验收。
