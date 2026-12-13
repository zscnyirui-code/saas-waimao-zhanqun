# J4：测试服部署后离线核对迁移

此检查回答“这几份材料是否相符”，**不证明来源、采集时点、库身份或部署成功**。它不连接 GitHub、服务器或数据库，不运行目标提交中的代码，不替代[升级前预检](J4-migration-upgrade-preflight.md)、备份与恢复演练，也不允许重跑部署。

1. 在可信本仓工作树使用项目约定的 Node，确认本地已有目标 main 提交和完整对象。独立核实仓库、40 位小写 SHA、对应的部署运行、尝试次数和部署作业；不可用旧成功记录替代失败的本次运行。Git 配置中的 origin 仅是附加一致性检查。
2. 由获授权人员在该次部署后、下次变更前，按升级前预检的只读导出规程提供测试服完整 `history.json`（仅 `name` 和 `sha256` 的非空数组）。必须确认环境与时间窗口无误；不得把缺失记录补成预期值。
3. 准备 `evidence.json`：顶层仅含 `schema: 1`、`run`（Actions 运行对象）、`jobs`（同一次尝试的完整作业响应，含 `total_count`、`jobs` 和步骤）及 `receipt`（仅 `run_id`、`run_attempt`、`job_id`、`text`）。`text` 是同一部署作业输出的五行规范回执原文，不含时间戳、命令回显或其他日志。两份输入均须为本地 UTF-8 普通文件，各不超过 8 MiB，保存在仓库之外，不要提交。
4. 从本仓根目录运行：

   ```sh
   node tools/accept/deploy-migration-proof.mjs --sha "$TARGET_SHA" --evidence "$RUN_JSON" --history "$HISTORY_JSON"
   ```

退出 0 且 `ok:true` 表示同一运行、尝试、部署作业及所需步骤的结果与回执一致，且目标 SQL 名称、原始字节 SHA-256 与部署后的每行历史完全匹配，无待应用迁移。返回的 `count` 是历史总数，不是本次应用数。退出非零时停止确认，重新核实原始证据与本地 Git 对象；不要改写历史或已应用迁移。单个 SQL 限 8 MiB，整批 Git 输出限 64 MiB。
