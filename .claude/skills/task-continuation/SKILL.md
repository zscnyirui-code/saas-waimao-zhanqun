---
name: task-continuation
description: 选取并推进下一个开发任务，或接着做一个中断、失败的任务。恢复流程结束后、一个任务完成后要进入下一个时使用。
---

# 任务续做

## 选任务

收到“继续”时先核对 `HANDOVER.md` 顶部的当前交接和相关任务备注，接上已经授权且依赖允许的第一项未完工作。没有这样的事项时再查队列。

```bash
node tools/eng/cli.mjs next --json
```

顺序：先看 `resumable`（`interrupted`、`failed`）里依赖仍然满足的，再看 `ready` 里优先级最高的。被别的会话的活锁占着的不选。`next` 已经去掉了别的分支在 `eng-claims` 上领着的、以及已有别人开着 PR 的任务（列在 `taken` 里）；输出里有“没能读取”或“没能查询已开 PR”的警告时，自己再查一遍已开 PR。所有剩余任务都被外部条件挡住时，把情况写进 `BLOCKERS.md` 并告诉所有者，不要硬做。

## 开工前

1. `node tools/eng/cli.mjs task show <ID>`：读验收条件、依赖、历史备注、上次的证据。
2. 认领并登记。Agent 标识用 `<角色>-<会话前 8 位>`，例如 `lead-f2fa22a5`：

   ```bash
   node tools/eng/cli.mjs agent register --id <agentId> --role <角色> --task <ID> --files "<负责的路径>" --expects "<交付物>" --accept "<验收条件>"
   node tools/eng/cli.mjs task claim <ID> --agent <agentId>
   ```

   `claim` 报 `locked` 或 `claimed_elsewhere`：别人（可能在别的分支、别的会话）正在做，换一个任务。报 `stale_lock`：走 `agent-recovery` 技能。报 `claims_unreachable`：远端 `eng-claims` 分支连不上，稍后重试，不要随手加 `--no-remote-claim`。

   领到后立刻提交、推送工作分支，向 `main` 开一个标题含 `[<任务ID>]` 的草稿 PR，让别的 Agent 也能看到（规则见 `docs/engineering/ENG-STATE-SPEC.md` §5.1）。
3. 读规格：模块任务读 `docs/spec/modules/<模块>.md` 和 `docs/spec/00-共用规范.md`；涉及的表读 `docs/DATABASE.md` 与 `packages/db/migrations/`。只带需要的上下文，不通读整个仓库。
4. 接续中断任务时，先看已有的东西：`git status`、相关目录的现状、`task show` 里的备注、最近检查点的 `pending_ops`。能继承的继承。

## 做

固定流程（`CLAUDE.md` 第 4 节）：验收测试先写 → 实现 → 独立审查 → 留证据。

- 模块级任务用 `Workflow` 工具按名调用 [module-pipeline](../../workflows/module-pipeline.js)。在 `args.modules` 传入模块编号数组，并按 `CLAUDE.md` 第 5 节在 `args.model` 显式指定当前可用的模型。Fable 额度可用时，工具输入示例为 `{"name":"module-pipeline","args":{"modules":["A1"],"model":"fable"}}`。
  测试作者、实现者、审查者是三个不同的 Agent，实现者不许改测试。并发 2–3 个，每个 Agent 只动自己名下的目录。
- 小修小补可以自己直接做，但测试与审查两步不能省。
- 每做完一小段有意义的进展：`node tools/eng/cli.mjs task note <ID> --text "…"`，并做一次轻量检查点。长任务期间定期 `agent heartbeat`，否则锁会过期；`eng-claims` 上的跨分支领取 6 小时无心跳就过期，`checkpoint save` 会顺带续期，也可以手动 `claims renew`。
- 需求追踪跟着走：`node tools/eng/cli.mjs req set <功能点> --status implemented --task <ID> --code <路径> --test <路径>`。

## 收尾

1. `node tools/eng/cli.mjs test run --task <ID> --suite <名字> -- <测试命令>`；失败就修，同一个问题连续三次修不好，把任务标 `failed` 并写清原因，换别的任务，别空耗额度。
2. `task set <ID> --status under_review` → 独立审查（另一个 Agent 按清单：租户隔离、权限、幂等、错误处理、敏感数据、与规格逐条对照）→ `task set <ID> --status testing` → 全部测试通过 → `task set <ID> --status passed`。
3. 功能点逐个 `req set <FP> --status verified --evidence <TR-…>`。
4. 用 `checkpoint` 技能做正式检查点，然后 `task set <ID> --status completed --checkpoint <CP>`。
5. `agent finish --id <agentId> --result done --summary "…"`，接着选下一个任务。

## 被外部条件挡住时

缺凭证、等审核、要花钱、要所有者授权：`node tools/eng/cli.mjs blocker add --title "…" --kind <类型> --needs "…" --affects <ID>`，`task block <ID> --reason "…"`，把适配器、配置模板、沙盒测试、错误处理这些不依赖外部条件的部分做完，然后继续别的任务。不要因为一个模块被挡住而停下整个项目。
