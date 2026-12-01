# 交叉评审报告：ENG-12 会话注入的文件级动态

- 任务编号：`ENG-12`
- 实现作者（actor）：`claude`
- 评审作者（actor）：`gemini`
- 评审结论：`APPROVED`（无高、中级发现；2 条低级建议）

评审范围：提交 `e102da7` 的 `tools/eng/lib/handoff-files.mjs`（181 行，已逐行通读）、`tools/eng/handoff-context.mjs` 与 `tools/eng/agy-relay.mjs` 的接入处（只看了 diff 统计与调用点）。

## 1. 租户隔离

- 本模块是只读的会话注入工具，不接触业务数据库与租户数据，不适用。唯一的“隔离”是不同 Agent 之间的文件活动，由任务锁展示，不做授权。

## 2. 权限矩阵

- 全程只读：`git status`、`git log`、读取 `.eng/locks/task-*.lock`；不写任何文件、不改任何状态。
- `makeGit` 用 `git --no-optional-locks`（第 35 行），不刷新索引，避免与其他 Agent 的 git 操作抢 `index.lock`。

## 3. 幂等性

- 纯查询，重复执行结果只随工作区变化；任务锁的“有效/已过期”判定与 `tools/eng/lib/tasks.mjs` 的 `lockIsLive` 同口径（`handoff-files.mjs` 第 104-107 行，用传入的 `now`，便于测试）。
- 低（读代码推断）：这份判定是复制了一份而不是复用 `lockIsLive`，将来任一边改了口径容易出现不一致；目前注释已写明需保持一致，且有测试覆盖。

## 4. 错误处理

- 失败关闭且不抛异常：不是 git 仓库、git 不可用、超预算或任何异常都返回空串（第 159-180 行），不会让会话启动失败。
- 钩子整体 3 秒超时下，git 调用共用 1400ms 总预算，用完跳过后续调用（第 16、29-43 行）。
- 实测：`node --test tools/eng/tests/eng12-file-activity.test.mjs` 通过（本次 60 项测试全部通过，含 `tools/eng/tests` 相关用例）；锁定清单 `locks-eng12-tests.json` 校验通过。
- 低（读代码推断）：`--untracked-files=all` 在含大量未跟踪文件的工作区上会消耗预算（第 46 行），超预算时该段为空而不是部分结果；属于预期降级，注入内容会少一行“未提交改动”，不影响安全。

## 5. 敏感数据

- 文件名、Agent 名、提交署名一律经 `clean()` 把控制字符（`\x00-\x1f`、`\x7f-\x9f`、U+2028、U+2029）换成 `?`（第 25-26 行），文件名里的换行无法伪造出新的一行注入内容；`MAX_CHARS = 800` 与单行上限限制注入体积（第 9-14 行）。
- 只输出路径、状态、时间与署名，不读取也不输出文件内容；`.eng/` 与各自动视图文件被 `NOISE` 排除（第 20 行），避免把运行噪声塞进每条用户消息。

## 6. 规格逐条对照

- 对照 ENG-12 目标：未提交改动（文件、状态、最后修改时间）、任务锁持有者、最近提交（谁改了哪些文件）三项都有对应函数 `uncommitted`、`taskLocks`、`recentCommits`；合并提交单独标注、冲突与删除有单独标记（第 59-70、148-150 行）。
- 锁定测试文件指纹一致（`ok: true`，1 个文件）。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低 | `tools/eng/lib/handoff-files.mjs:104-107` | 任务锁有效性判定复制了一份，不是复用 `lockIsLive` | 读代码推断 | 建议，不阻塞 |
| 低 | `tools/eng/lib/handoff-files.mjs:46` | 大量未跟踪文件时 git 超预算，段落降级为空 | 读代码推断 | 建议，不阻塞 |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-eng12-tests.json`（`ok: true`）
- 独立测试：`node --test tools/eng/tests/eng12-file-activity.test.mjs`（通过）
- 统一验收门禁：`pnpm accept`（见本次任务收尾记录）
