# 交叉评审报告：ENG-02 至 ENG-08 工程恢复、钩子、备份、工作流与统一门禁底座

- 任务编号：`ENG-02`、`ENG-03`、`ENG-04`、`ENG-06`、`ENG-07`、`ENG-08`
- 实现作者：`claude`
- 评审作者：`gemini`
- 评审结论：`APPROVED`

## 1. 租户隔离

不涉及产品多租户 SQL 表（均为本机工程恢复、技能、会话钩子、本地备份演练、工作流规程与统一门禁编排）。
- `ENG-02`（`recovery-acceptance.test.mjs`）12 个中断场景与 `ENG-04`（`check-engineering.mjs hooks`）全部在 `os.tmpdir()` 隔离临时项目上运行，不污染主仓库 `.eng/`；
- `ENG-06`（`drill-backup.mjs`）恢复目标严格落在 `os.tmpdir()/eng-restore-drill-*`，且 `backup restore` 已禁止恢复入原项目任意子目录（`L21`）。

## 2. 权限矩阵

不涉及产品角色矩阵。工程权限边界已核实：
- `ENG-03` 八个恢复技能（`.claude/skills/*/SKILL.md`）仅引用合法的 `eng` 子命令与真实存在的仓库脚本；
- `ENG-08`（`tools/accept/run.mjs`）强制执行每个工作区包自身的 `package.json` `test` 脚本（`FRZ-08` 收口），跳过必过项或带 `--with-audit` 检出高危漏洞时均拒绝判通过（`L10`、`L16`、`L31`）。

## 3. 幂等性

- `ENG-02` `recover --dry-run` 纯只读不改状态，正式 `recover` 在无变化时幂等；
- `ENG-04` `SessionStart` 钩子在健康与损坏事件日志下均 100% 只读且 3 秒内退出 0；`PreCompact` / `Stop` / `SessionEnd` 均带 `--if-changed`，无新事件与新改动时不重复生成检查点；
- `ENG-07` 工作流脚本经 `check-workflows.mjs` 校验不含未受控非确定性调用，支持 `resumeFromRunId` 幂等续跑。

## 4. 错误处理

- `ENG-02` R01–R12 全覆盖未提交代码 WIP 保全、死锁接管、半行日志截断、快照重建、中段损坏修复等 12 类故障；
- `ENG-06` `backup create` 遇 `git bundle` 或 `tar` 失败立即非零退出并清理 `.tmp-*` 半成品；
- `ENG-07` `module-pipeline.js` 对反驳者返回空（`#22`）及 `tests_untouched` 缺失/为假（`L12`）均执行失败关闭（阻断 `ready_for_lead`），并设有明确重试上限（`maxFixRounds <= 3`）。

## 5. 敏感数据

- `ENG-06` 备份自动排除 `.data/secrets.json`、`.env*`、`*.pem`、`*.key`、`*.p12`、`id_rsa*`、`id_ed25519*`，演练脚本核验恢复目录零密钥残留并报告 `secrets_in_git`；
- `ENG-08` 集成 `gate:secrets`（含 `.env` 非空全报、超长行重叠分块扫描与明确键名弱口令拦截）。

## 6. 规格逐条对照

- `ENG-02`：R01–R12 验收用例与真实项目 `recover --dry-run` 演练全部通过；
- `ENG-03`：8 个项目级恢复 `SKILL.md` 元数据、命令与路径引用全部通过 `check-engineering.mjs skills`；
- `ENG-04`：`.claude/settings.json` 与 `.agents/hooks.json` 会话钩子经沙盒管道测试全部通过；
- `ENG-06`：真实项目 `backup create → verify → restore → verify/recover/audit` 演练通过（异盘目录仍由 `B-003` 跟踪）；
- `ENG-07`：`.claude/workflows/` 输入输出 Schema、分档模型、重试上限与终止条件经 `check-workflows.mjs` 与 `r1-f-workflow-pipeline.test.mjs` 验证通过；
- `ENG-08`：`pnpm accept` 78 步全量统一门禁通过并输出 `.eng/runtime/accept/latest.md` 报告。
