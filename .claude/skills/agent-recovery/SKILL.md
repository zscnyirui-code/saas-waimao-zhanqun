---
name: agent-recovery
description: 处理中断的 Agent、子代理、Workflow 或会话留下的任务。恢复报告里有 interrupted 的任务、task claim 报 stale_lock、Workflow 中途失败或被终止、某个 worktree 里有没人管的未提交代码时使用。
---

# Agent 中断恢复

前提：原 Agent 的聊天上下文已经没有了，只能靠工作区和结构化状态接手。

## 步骤

1. **看清现场。**

   ```bash
   node tools/eng/cli.mjs agent list --json
   node tools/eng/cli.mjs task show <ID> --json     # 状态、认领者、备注、证据、分支、worktree
   git worktree list --porcelain
   git status --short
   ```

   任务登记了 worktree 或分支的，到那里看：`git -C <worktree> status --short`、`git -C <worktree> log --oneline -5`。

2. **确认原 Agent 真的不在了。** 判断依据只有三个：任务锁过期、开机标识变了、它所在的会话已经结束。恢复报告的 `active_foreign` 里列的是还活着的，不要碰。拿不准时宁可等，不要抢。

3. **保全成果。** 有未提交改动时，先做保全检查点（见 `checkpoint` 技能的 `--wip`）。worktree 里的改动同样保留，不删 worktree。

4. **把任务标为中断**（`recover` 通常已经做了）：

   ```bash
   node tools/eng/cli.mjs task release <ID> --agent <原agentId> --to interrupted --reason "<依据>"
   node tools/eng/cli.mjs agent finish --id <原agentId> --result interrupted --summary "<留下了什么>"
   ```

5. **评估已有的工作，决定怎么接。** 对照任务的验收条件和它负责的文件范围：

   | 现场情况 | 做法 |
   |---|---|
   | 代码基本完成，只差测试或审查 | 接着跑测试、做审查，从中断的位置继续 |
   | 做了一部分，方向对 | 新 Agent 认领后继承已有代码，补完剩下的 |
   | 测试跑到一半 | 重新完整跑一遍，旧的半截结果不算证据 |
   | 留下的代码编译不过、方向错了 | 用保全检查点留底后，回到上一个有效检查点重做这个任务的那部分文件 |
   | 卡在外部条件 | 记阻塞项，`task block` |

6. **新 Agent 接管。** 同一个任务同一时间只能有一个持有者：

   ```bash
   node tools/eng/cli.mjs agent register --id <新agentId> --role <角色> --task <ID> …
   node tools/eng/cli.mjs task claim <ID> --agent <新agentId>          # 中断状态可直接认领
   node tools/eng/cli.mjs task claim <ID> --agent <新agentId> --steal  # 只在锁确实已死时用
   ```

7. 接管后按 `task-continuation` 技能继续，跑必要的测试与审查。

## Workflow 中断

Workflow 的运行记录在会话目录里，带 `runId`。同一个会话里可以用 `Workflow({scriptPath, resumeFromRunId})` 续跑，已完成的 Agent 直接取缓存结果。跨会话没有缓存：按上面的步骤逐个任务核对现场，再决定重新发起哪些 Agent。

## 禁止

- 不把中断的任务记为完成；不因为“代码看起来写完了”就跳过测试。
- 不删别的 Agent 的分支、worktree 和未提交代码。
- 不让两个会话同时接同一个任务；发现重复认领时，后来的那个退出。
