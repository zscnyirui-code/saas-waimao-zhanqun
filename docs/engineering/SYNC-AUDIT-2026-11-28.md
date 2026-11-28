# 多 Agent 进度同步核查（2026-11-28）

- 起因：所有者反映 Gemini 的陆续开发似乎没有进入项目的最新进度，担心 Claude app 接手时重复或遗漏。
- 核查人：Claude（`lead-f721b41f`），对应工程任务 `ENG-11`。
- 结论先行：**代码、测试和功能点状态都没有丢**；丢的是“可见性”——各模型注入的上下文、给人看的日志和署名都不完整，其中 Gemini 侧有一个让它看不到真实任务状态的缺陷。

## 1. 没有遗漏的部分（逐项核对）

| 核对项 | 方法 | 结果 |
|---|---|---|
| 分支、工作树、暂存 | `git worktree list`、`git branch -a`、`git stash list` | 只有一个工作树和 `main` 分支，没有 stash；工作区已全部提交 |
| 9 个保全快照 `refs/eng/wip/*` 与 3 个 Codex 快照 `refs/codex/turn-diffs/*` | `node tools/dev/check-snapshots.mjs` 逐文件对比 `main`，可疑处逐行人工确认 | 改动都已在 `main`（相同，或 `main` 已演进且保留了改动）。人工确认的几处：`rpc-client` 中断时的占位桩已被正式实现替换；数据层的递归成员关系检查与导出以新写法存在；`.mwgrc`、`pnpm-workspace.yaml` 是后来更完整的版本；`.vitest/json/output.json` 是测试输出，本不该入库 |
| Gemini 的测试 | `pnpm accept`（执行每个包自己的 test 脚本） | `PKG-34..37` 的测试都在仓库里并通过，统一验收 78/78（TR-000104）；证据日志 TR-000095..098 已入库 |
| 测试锁定（J2-03） | 41 份锁定清单逐份 `verify-tests` | 全部通过，锁定之后没有测试被改过 |
| 功能点状态 | `node tools/eng/cli.mjs req stats` | verified 9 / implemented 116 / in_progress 420 / planned 51，与 Gemini 交接里的数字一致；`PKG-01..37` 都已登记为完成 |

## 2. 真正的问题

| # | 问题 | 后果 | 整改 |
|---|---|---|---|
| 1 | Claude 侧会话注入（`tools/eng/handoff-context.mjs`）只取 HANDOVER 第一个区段，谁最后写交接，谁的进度在上面 | Claude app 自动看到的进度可能缺 Gemini 的最新交付，有重复开发的风险 | `ENG-11`：注入时附上从 `.eng/state.json` 自动生成的全员进度摘要 |
| 2 | Gemini 侧 `tools/eng/agy-relay.mjs` 读 `.eng/tasks.json`，这个文件不存在，错误被吞掉；现有测试也用 `tasks.json` 造夹具，把缺陷固化了 | Gemini 每次注入的“进行中 / 就绪”都是空的，只能凭 HANDOVER 摘录自己定方向——这很可能是它在任务图之外连开 `PKG-*` 批次的原因 | `ENG-11`：改读 `.eng/state.json`，附同一份全员摘要；测试按新规格修正 |
| 3 | 41 份 J2-03 测试锁定清单放在被 `.gitignore` 的 `.eng/runtime/` | 不入库、不进检查点和备份；换机或清理后无法证明测试没被改过 | 已移到 `.eng/test-locks/`（入库）；`ENG-11`：`lock-tests` 拒绝写进 `.eng/runtime/` |
| 4 | 1101 条事件署名为 `cli`：2026-11-27T18:36Z 起 `session=nosession` 的批量功能点更新（992 条）、自动检查点（85 个）等 | 看不出是谁做的 | `ENG-11`：识别 Antigravity 环境、Antigravity 钩子设 `ENG_ACTOR=gemini`。历史事件只增不改，以本文为准：上述时段 `actor=cli`、`session=nosession` 的事件来自 Antigravity（Gemini） |
| 5 | 检查点提交的尾注固定用项目配置的 “Claude Fable 5.2”，Gemini 的提交也这样署名 | Git 历史里看不到 Gemini 的贡献 | `ENG-11`：提交带 `Eng-Actor`，非 Claude 的提交不带 Claude 署名 |
| 6 | 两套给人看的进度记录：Gemini 写 `DEVELOPMENT.html` 与 `任务进度/`，Claude 只写 HANDOVER | 各自缺对方的工作；`任务进度/进行中/` 里留着 11-27 的旧卡片 | 规则：交付方都在 `DEVELOPMENT.html` 写一条；已补 Claude 11-28 的记录；已完成的旧卡片移到 `已完成/` |

## 3. 防止再次发生

1. **注入不靠人记得写**：两侧会话注入都自动附上从工程状态生成的全员进度（进行中、已中断、就绪、最近完成、最新检查点），HANDOVER 顶部区段只写方向、下一步和禁忌。
2. **唯一进度源**：任务、功能点、测试证据、检查点只经 `node tools/eng/cli.mjs` 记录；`HANDOVER / TASKS / PROGRESS / TRACEABILITY` 由 `eng render` 生成；`DEVELOPMENT.html` 与 `任务进度/` 只是给人看的日志。
3. **任务只从任务图来**：只认领 `eng next` 列出的任务；确需新任务先 `task add` 登记依赖，不在任务图外另开批次。
4. **证据随仓库走**：测试锁定清单写在 `.eng/test-locks/`，工具拒绝写进被忽略的目录。
5. **署名自动带上**：Antigravity 环境与钩子自动署名 `gemini`，提交带 `Eng-Actor`。
6. **再怀疑有遗漏时**：`node tools/dev/check-snapshots.mjs` 一条命令核对所有快照引用是否已进 `main`。

## 4. 仍需所有者确认

- Codex 设了 2026-11-29 13:05（太平洋时间）的一次性唤醒，会在本地 Claude 会话里追加 `FRZ-09` 的 Figma 任务（卡片见 `任务进度/进行中/`）。它与当前“先打通 `FRZ-03 → FRZ-04`”的优先级是否冲突，由所有者决定。
