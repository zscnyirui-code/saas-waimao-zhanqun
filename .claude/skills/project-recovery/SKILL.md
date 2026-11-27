---
name: project-recovery
description: 恢复本项目的开发状态并继续未完成的任务。新会话开始、上下文被压缩、应用或系统重启、额度恢复、模型切换之后使用；所有者说“继续开发”“恢复项目”“接着干”时也用它。
---

# 项目恢复

目标：只凭本地文件把项目接起来，然后马上继续干活。**不重新分析需求，不重新设计架构，不重做已通过验收的工作，不需要所有者重新解释任何事。**

## 步骤

1. **跑恢复命令，读它的报告。**

   ```bash
   node tools/eng/cli.mjs recover --json
   ```

   - 退出码 3（状态损坏且没修好）：运行 `node tools/eng/cli.mjs repair`，再重跑 `recover`。还不行，从最近的备份或检查点取回 `.eng/`（见 `database-recovery` 技能里“恢复工程状态”一节），不要手工编辑 `events.jsonl`。
   - `git.wip_snapshot.error` 提到无权写 `.git`：这是沙盒限制。有未提交改动时，对下面这一条命令单独申请脱离沙盒，把工作区保全到隐藏引用：

     ```bash
     node tools/eng/cli.mjs checkpoint save --wip --trigger recover --note "恢复前保全未提交改动"
     ```

2. **读两份文档**：`HANDOVER.md`（上一个会话留下的交接）、`BLOCKERS.md`（等所有者处理的事）。`CLAUDE.md` 已自动加载。

3. **按报告逐项处理：**

   | 报告里的内容 | 怎么办 |
   |---|---|
   | `integrity.repaired` 不为空 | 记一笔，继续 |
   | `git.dirty` 为真 | 先看 `git diff --stat` 和未跟踪文件，判断属于哪个任务。可能是所有者手工改的，一律保留 |
   | `git.in_progress_op` 不为空 | 有做到一半的合并或变基。先弄清楚是谁、为什么，再决定继续还是中止；拿不准就问所有者 |
   | `interrupted` 不为空 | 对每个任务用 `agent-recovery` 技能 |
   | `active_foreign` 不为空 | 别的会话还活着并占着这些任务，不要碰 |
   | `audit.problems` 不为空 | 状态记录与实际不符。以代码和测试证据为准，逐条修正状态 |
   | `checkpoint.ok` 为假 | 用 `checkpoint` 技能补一个新的检查点；旧的坏检查点不要删 |
   | `env.diffs` / `env.missing` 不为空，或 `services.fresh` 为假 | 用 `environment-recovery` 技能 |
   | `db` 里的迁移版本与 `packages/db/migrations/` 对不上 | 用 `database-recovery` 技能 |
   | 接下来要做 Figma 设计、恢复并补登记，或按 Figma 稿实现界面 | 用 `figma-state-recovery` 技能核对真实文件，即使 `figma.files` 为空 |

4. **恢复任务并开工。** 用户要求继续时，从 `HANDOVER.md` 顶部人工交接的下一步开始，核对任务备注与适用的依赖。有具体新指令时按本轮指令执行。当前交接没有可推进事项时，用 `node tools/eng/cli.mjs next` 查看就绪和可接续的任务，再用 `task-continuation` 继续。

5. **给所有者一段话的汇报**：现在在哪个阶段、发现并处理了什么、接着做哪个任务、有没有新的待批事项。然后直接干，不等回复。

## 绝对不做

- 不 `git reset --hard`、`git checkout -- .`、`git clean`、`git stash drop`，不删 worktree，不清库，不删 `.data/`、`.eng/`。
- 不把中断的任务标成 `passed` 或 `completed`。有部分实现的，先评估能不能接着用，不要直接删了重写。
- 不因为状态文件写着“完成”就相信它；要能在代码和测试证据里找到对应的东西。
- 结果不明的外部操作（发信、发帖、收款、建外部资源）不直接重试，先核实它到底成没成。
