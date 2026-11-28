# 交叉评审报告：ENG-01 工程状态系统 CLI（tools/eng）

- 任务编号：`ENG-01`
- 实现作者：`claude`
- 评审作者：`gemini`
- 评审结论：`APPROVED`

## 1. 租户隔离

不适用产品多租户 SQL 表（`tools/eng` 为单仓库本地零依赖工程状态 CLI）。测试套件全部在 `os.tmpdir()` 隔离沙盒目录中带 `--root` 运行，不触碰真实项目 `.eng/` 与 `.git/`。

## 2. 权限矩阵

不涉及产品 `packages/core/src/authz.ts` 角色。工程锁与操作权限边界已全面收紧：
- 全局写锁 `state.lock` 引入 `state.lock.break` 串行破锁锁与随机 `token` + `ino` 核对（`#1`）；
- 任务锁增删全部纳入全局写锁 `tx.onCommit` 临界区，且 `task release` / `removeLockOf` 严格核对持有者身份（`#15`、`L13`）；
- `req set --status verified` 与 `task set --status passed` 强制校验本任务关联证据与仓库内真实普通文件（`#11`、`L2`、`L22`）。

## 3. 幂等性

- `req import`、`task claim` 同 Agent 重复认领续期、`checkpoint save --if-changed`（`#17`）与 `eng render` 自动区替换（`#10`）均满足严格幂等；
- 检查点清单与证据日志采用独占创建（`linkSync` / `wx`）并结合磁盘与 Git 最大编号分配，防止事件日志回滚后覆盖既有快照或证据（`#5`、`#28`）。

## 4. 错误处理

- 崩溃半行截断移入 `quarantine/`、`state.json` 落后自动补放、`project.json` 损坏或 `project_id` 失配时禁止误导执行 `init` 并支持从 Git 历史取回（`#18`、`L5`、`L20`）；
- `test run --timeout` 使用独立进程组（`SIGTERM` → 宽限 → `SIGKILL`）并在子进程退出后按时销毁管道返回（`#9`、`#16`、`#24`）；
- `backup create` 采用 `.tmp-*` 临时目录原子改名，`git bundle` 失败即报错退出且不污染 `prune` 保留份数（`#25`、`#26`）。

## 5. 敏感数据

- `secret-paths.mjs` 统一拦截 `.env*`、`*.pem`、`*.key`、`*.p12`、`id_rsa*`、`id_ed25519*` 进入检查点 Git 对象与工作区备份包，并对历史已在 Git 引用中的密钥路径如实告警（`#4`、`#13`）；
- `records.mjs` 的 `makeRedactor` 在实时流与证据日志写盘前自动脱敏 `.data/secrets.json`、敏感环境变量及连接串口令（`L29`）。

## 6. 规格逐条对照

已逐条核对 [ENG-STATE-SPEC.md](../ENG-STATE-SPEC.md) §1–§12 全部契约及 `.eng/runtime/review/eng-tooling-r1.json` 全部 **27 条确认发现 + 31 条低级发现**，逐条代码与回归测试映射详见 [ENG01-R1-VERIFICATION.md](../ENG01-R1-VERIFICATION.md)。`pnpm test:eng` 与 `pnpm test:gates` 全绿通过。
