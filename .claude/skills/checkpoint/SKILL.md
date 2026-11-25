---
name: checkpoint
description: 保存工程检查点。完成一个可独立验收的工作单元、数据库迁移前后、重要架构调整前后、Agent 交接、合并分支前后、完成重要测试、做任何可能改变工程状态的操作之前、感觉上下文快要压缩、额度告急、结束会话或暂停项目之前使用。
---

# 检查点

检查点要在开发过程中持续保存，不能只指望会话结束时保存一次：断电和崩溃不会提前打招呼。

## 三种力度

| 力度 | 命令 | 什么时候用 |
|---|---|---|
| 轻量 | `node tools/eng/cli.mjs checkpoint save --note "…" [--task ID] [--todo "…"]` | 工作进行中，随手记一笔：做完了什么、还剩什么。不写 Git |
| 保全 | 上面的命令加 `--wip` | 要做有风险的操作、要交接、要离开，而代码还不适合提交。把工作区存成隐藏引用，不动索引、工作区和分支 |
| 正式 | 上面的命令加 `--commit` | 一个工作单元通过了测试，可以进历史。提交并打 `cp/` 标签 |

后两种要写 `.git`。正常情况下沙盒内就能做；输出里出现“Git 未写入”并提到 `Operation not permitted` 时（仓库是本次会话里新建的、沙盒配置还没刷新），对那一条命令单独申请脱离沙盒，命令里不要夹带别的操作。写不进去也不丢东西：清单已经保存，之后用 `node tools/eng/cli.mjs checkpoint commit <CP>` 补上 Git 那几步。

会话 Hooks 会在压缩前、每个回合结束、会话结束时自动做轻量检查点（状态没变就跳过）。它们是兜底，不能代替你在工作单元完成时做的正式检查点。

## 正式检查点的顺序

1. 相关测试用 `node tools/eng/cli.mjs test run --task <ID> --suite <名字> -- <命令>` 跑过并留下证据。
2. `node tools/eng/cli.mjs task set <ID> --status passed`（没有证据会被拒绝）。
3. `node tools/eng/cli.mjs render`，让 `TASKS.md`、`PROGRESS.md`、`HANDOVER.md`、`BLOCKERS.md`、`docs/TRACEABILITY.md` 跟上。
4. `node tools/eng/cli.mjs checkpoint save --commit --task <ID> --note "<做了什么>"`。
5. `node tools/eng/cli.mjs task set <ID> --status completed --checkpoint <CP>`。
6. `node tools/eng/cli.mjs checkpoint verify --latest`，确认完好。

## 写 note 和 todo 的要求

接手的人没有你的上下文。`--note` 写清这一步做成了什么；每个 `--todo` 写一件还没做完的具体事（哪个文件、卡在哪、下一步是什么）。不要写“继续开发”这种话。

## 验证与取回

```bash
node tools/eng/cli.mjs checkpoint list --last 5
node tools/eng/cli.mjs checkpoint verify --latest          # 完整性与漂移
node tools/eng/cli.mjs checkpoint restore <CP> --to <新目录>   # 只读取回到新目录，不动当前工作区
```

## 提交信息

`eng` 生成的提交标题是 `checkpoint(CP-…): <note>`。手工提交时，说明写清做了什么、为什么，末尾加上：

```
Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>
```

不提交 `.env`、密钥、`.data/`、`.tools/`、`.backups/`。当前阶段不使用任何云端 Git，不 `git push`。
