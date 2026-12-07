# 完整备份与恢复

[English](en/backup-restore.md) · [文档索引](README.md)

这些命令处理私有离线备份。先正常停止使用该数据目录的服务。备份与服务共用 SQLite 所有权锁；仍有服务、原生命令或无法确认停止的进程时拒绝备份，不会为了备份而终止进程。数据目录优先级为 `--data-dir`、进程环境变量 `HIVE_DATA_DIR`、服务配置文件中的 `HIVE_DATA_DIR`、项目 `data`。需要读取配置时，使用 `HIVE_ENV_FILE` 或项目 `.env`，不输出密钥；显式目录或进程变量已给出时无需加载文件。默认目录固定在项目内；显式相对路径按调用目录解析，建议配置绝对路径。数据目录之外的环境配置应单独安全保管。

```powershell
node scripts/backup.mjs backup release --data-dir "D:\HiveData" --output "D:\HiveBackups\release"
node scripts/backup.mjs verify --bundle "D:\HiveBackups\release"
node scripts/backup.mjs restore --bundle "D:\HiveBackups\release" --data-dir "D:\HiveRestored"
node scripts/backup.mjs restore --bundle "D:\HiveBackups\release" --data-dir "D:\HiveRestored" --apply
```

不带 `--apply` 的恢复只演练校验，不创建目标目录；目标必须不存在或为空。已有内容不会覆盖。`node scripts/backup.mjs release` 的旧 label 形式保留，但输出现在是完整目录包，不再是单个 SQLite 文件；默认存放在数据目录同级的 `hivescope-backups`。历史 `data/backups` 数据库快照继续保留，不能当作完整恢复包。

包内包含一致数据库、CAS 附件及成果、会话、工作副本及其 Git 元数据、设置、文档索引、命令日志和写回 journal。明确排除根目录 QA、历史 backups、协调锁和数据库 WAL/SHM；其他普通持久文件不会笼统跳过。链接、特殊文件、路径穿越和大小写冲突会拒绝；目前是同机、同操作系统的可信宿主恢复合同，不能当跨平台会话迁移或操作系统沙箱。备份可能含用户资料、会话和工具参数，应按私有数据保存；不属于源码发布包。

清单在所有复制与校验通过后原子发布。文件和目录子树在复制前后核对身份，实际 blob 地址与内容哈希、工作区 manifest 的文件引用、会话身份和输入历史均检查。模型候选稿的语义 digest、验收器 digest 不会误当附件。官方 SDK 固定响应测试已验证：已有历史跨数据目录后仍能由官方 resume 继续读取首轮内容；从未输入的会话使用持久化 prepared 证明和相同会话身份，经官方 start API 接收首条输入。已有输入证据却缺失历史或输入收据时拒绝，不会清空历史重建。旧零输入数据缺少准备态证明时也不会假装已具备可恢复历史。

外部原目录中的 `.hivescope-*.before/.new/.rolledback` 从连接和操作记录派生路径后单独归档；目录备份包含完整子树。恢复只把它们放入 `backup-evidence/<backupId>/external`，不写回原目录。prepared、applying 及 needs_reconciliation 写回记录恢复为待核对，保留原始 journal 精确字节、原状态、哈希和证据映射。已验收成果、unknown 副作用和人工 hold 不重置。原目录连接仍保留其来源记录，继续使用前应核对实际原目录与恢复记录；不要同时调度源数据与恢复副本中的同一项工作。

安装前校验整个包，安装后再核对目标全部内容。安装期间保留 `.hivescope-restore-incomplete.json`；任何失败均保留现场，服务拒绝启动该目录。不要删除标记强行启动，排查后选择另一个空目录重新恢复。完整恢复清单和变换收据保存在 `backup-evidence/<backupId>`。原生停止证明、兼容版本、能力验证以及副作用核对继续按现有机制处理；文件复制成功不等于模型任务完成或未知操作已安全执行。

嵌入式入口关闭时也会等待其文件/文档资源结算后才释放数据锁。全量验收结果见[框架加固记录](framework-hardening.md)；SDK 固定响应与真实模型效果分开记录。
