# 交接：给 11-28 晚停手的 Mac 会话（2026-11-29 写）

读者：所有者 Mac 上原来负责本项目的 Claude Code 会话（Ultra 账号，提交作者 `shao`）。你最后一次提交是 `19f2005`（2026-11-28 21:45 PST），之后额度用完。
这段时间所有者在 claude.ai 的云端会话里继续推进，那边的聊天你看不到，**所有结果都已在 GitHub 的 `main` 上**（截至 `22ddea1`）。

> **11-29 20:59 UTC 更新**：所有者在 Mac 上让 DeepSeek 把 FRZ-04 半成品直接提交进了 main（`22ddea1`：锁定清单 `locks-frz04-tests.json`、21 个锁定测试、`0007_core_mirror.sql`、core 权限常量、`rulings.md` R-035..R-142）。0945..0970 的迁移实现**不在**这次提交里。这次提交改了 `packages/db/tests/client.test.ts` 与 `invariants.test.ts`，它们同时在旧的 `locks-frz03-db-tests.json` 里，所以 **main 上 `agents-ci` 的锁定测试检查现在是红的**；见第 5 节。读完本文件就能接上，细节按链接去看。

## 1. 先做：保全本地改动，再同步 main

FRZ-04 的测试与部分实现已在 `22ddea1` 入库；Mac 工作区若**还有**没提交的改动，云端看不到，丢了就没了。按顺序：

1. `git status`，看清有哪些未提交文件。
2. `node tools/eng/cli.mjs checkpoint save --wip --note "FRZ-04 实现进行中，同步 main 前保全" --actor claude`，确认输出里有 `refs/eng/wip/...`（沙盒内写不了 `.git/`，这一条要申请脱离沙盒，见 ADR-0004）。
3. `git fetch origin`，然后 `git merge --ff-only origin/main`。
   - 本地 main 没有新提交时应能快进。git 若因本地改动与 main 改到同一文件而拒绝：`git stash` → 再快进 → `git stash pop`。
   - `pop` 冲突只出现在 `.eng/`（事件日志、`state.json`）时：以 main 为准，再用 eng CLI 把你自己的备注重新追加、`eng render`（PR #4、#5 都是这样处理的）。冲突出现在代码或文档里：停下，告诉所有者。
4. `node tools/eng/cli.mjs recover`，再读 `HANDOVER.md` 第一个区段。

注意 Mac 上的自动推送（LaunchAgent `local.trade-platform.autopush` → `tools/dev/autopush.sh`）只做快进推送；本地 main 落后时它推 main 会被拒绝，这是正常的，同步后恢复。

## 2. 你停手后 main 上合并了什么

| PR | 内容 | 对你的影响 |
|---|---|---|
| #2 `87baca5` | **ENG-15：多模型协作改走 GitHub 原生**（Issue 分派、PR 策略检查 `agents-policy`、`agents-ci`、合并后写回 `.eng`），用官方开源 Action。ENG-14（自写的传输层）已阻塞停用；ENG-13 单机调度器只留作备用。三批锁定测试 199 条，证据 TR-000134/135，检查点 CP-000195，状态 `passed`，等 `XR-ENG-15`。另修了全新克隆里 `.eng/runtime` 不存在导致的 J2-03/J2-04 失败（`887bd81`）。 | 规格 [AGENTS-ON-GITHUB.md](AGENTS-ON-GITHUB.md)、所有者设置 [owner-setup.md](agents/owner-setup.md)、成员工位 [claude-routine.md](agents/claude-routine.md)。 |
| #3 `340aa8e` | 云服务器实测写进 [ENVIRONMENT.md](../ENVIRONMENT.md) 第 7 节；FRZ-07 备注：九个镜像摘要是占位值。 | 见第 4 节。 |
| #4 `c31f500` | 写回 `.eng` 的身份改用 GitHub App 现换的一小时令牌（变量 `AGENTS_WRITEBACK_APP_ID`、密钥 `AGENTS_WRITEBACK_APP_KEY`）。 | 无需你动作。 |
| #5 `8c8adb8` | **进度文档与代码核对，修正 19 处不一致**，以 `.eng/state.json` 与 `eng status` 为准：撤回无依据的“总完成度 42%–46%”；“基线 28 张表 100% 接通”更正（`0001_init.sql` 实为 36 张）；登记 B-014。 | 记录：[一致性修正](../../任务进度/已完成/2026-11-29-进度记录与代码一致性修正.html)。**进度数字只引用 `eng status` 与 [TRACEABILITY.md](../TRACEABILITY.md)。** |
| #6 `bcb4ccc` | ENG-15 按开通手册评审修正：贴标签前先建缺的标签、Codex Action 放行机器人触发（`allow-bots: true`）、任一作业失败时贴 `agents:hold` 并摘掉分派；私有仓库要 GitHub Pro；机器人用经典令牌。 | 无需你动作。 |

## 3. 流水线：已合并，还没开通

- 流水线在所有者完成 [owner-setup.md](agents/owner-setup.md) 并设仓库变量 `AGENTS_ENABLED=1` 之前**不运行**。
- 私有仓库需要 **GitHub Pro** 才有环境密钥和规则集；升级是花钱的事，由所有者决定。
- 所有者手里有一份命令版开通手册（第 2 版，`pipeline-setup-runbook.txt`，在云端项目的共享文件夹里，不在仓库），执行后回传 `pipeline-report.txt`。还没回传。
- **规则集打开后的变化**：本地会话不能再直推 main，要在自己的分支里提交、开 PR，由所有者合并；`autopush.sh` 推 main 会被拒，owner-setup 建议改成只推 `cp/*` 与 `refs/eng/wip/*`（改 `tools/` 要所有者批准）。现在规则集还没开，但为了避免和写回流程同时追加 `.eng/events.jsonl` 冲突，**建议从现在起就走分支加 PR**。

## 4. 云服务器 38.55.254.22（状态来自执行方报告，Claude 没有亲自登录核对）

- 所有者让 GPT 在 Mac 上照 `cloud-host-runbook.txt` 部署。Ubuntu 24.04.5，16 核 31 GB；项目跑在无 sudo 的 `agents` 用户下，仓库在 `/home/agents/saas-waimao-zhanqun`（克隆时 HEAD `87baca5`，只读部署密钥）；ufw 只放 22。
- PostgreSQL 18.7 + pgvector、`stack` 在跑，迁移全部应用。真库测试：`@platform/db` 309 过 1 跳过，`db-repositories` 24 过；`drill-stack` 与 `--crash` 通过。
- 全量验收第一次 77/78：`test:launch-readiness` 有 9 个用例超时，单独复跑通过，原因未查，所以这台机器上**还不算稳定通过**。
- 没做：Docker（手册第 7 步）、自托管运行器（第 8 步）。
- **安全待办（所有者本人）**：root 仍可用密码登录，22 端口对公网开放，且这个密码出现过在聊天记录里。要换密码并改成只允许密钥登录。任何密码、密钥都不要写进仓库或报告。
- 云端 Claude 会话连不上它的 SSH，只能经 Mac 操作。

## 5. 当前任务状态（以 `node tools/eng/cli.mjs status` 为准）

- **FRZ-04（P0，进行中，锁在你名下 `lead-f721b41f-f04`）**：验收测试已全部锁定并于 `22ddea1` 入库（21 个文件，`locks-frz04-tests.json` 校验通过），同时入库的还有 `0007_core_mirror.sql`、core 权限常量和 `rulings.md` R-035..R-142。0945..0970 的迁移和 `packages/db/src` 的改动还没做或没提交。
- **main 的 CI 红了**：`locks-frz03-db-tests.json` 仍锁着 `client.test.ts`、`invariants.test.ts` 的旧哈希，而 FRZ-04 按裁定改了这两个文件并在 `locks-frz04-tests.json` 里重锁。要由测试作者（不是实现者）把 FRZ-03 清单里这两条标为由 FRZ-04 接管或重锁，并在 FRZ-04 备注里说明；这是改 `.eng/`，走 PR 让所有者批。在这之前所有 PR 的 `agents-ci` 都会红。实现顺序与待办见 `task show FRZ-04` 最后几条备注（A：0945/0946/0950 → 0955 → 0100..0940 按段修正 → 0960/0965/0970 → `packages/db/src`；B：actor 必填后要测试作者改的测试；C：裁定 ⑦ 未覆盖项补测试）。
- **ENG-05**：已中断（stale_lock，`lead-f2fa22a5`）。
- **FRZ-09（进行中，锁在云端会话 `claude-cloud-figma`）**：PR #9、#10 已合并。Figma 设计稿 v1 已写入[真实文件](https://www.figma.com/design/7mr9fvY1SlHWP3QUu2ndvK)，44 个可编辑 Frame 加 Tokens v1 变量和 7 个组件，已 `figma upsert` 登记；下一步是按 Frame 实现 `apps/admin`。不要和那边重复做，接手前先看 `eng status`。
- **就绪**：M-J3、XR-ENG-12、XR-FRZ-08、XR-ENG-13、XR-ENG-15、ENG-10。四个 XR 必须由 Codex 或 Gemini 做（B-014），Claude 只登记不代做。
- 最近一次完整 `pnpm accept` 留证是 TR-000124（11-28，78/78）；11-29 的提交只跑了部分门禁。
- 9 个 `verified` 全是 J2 工程规范点，产品功能点 `verified` 为 0。

## 6. 所有者已定的决策（照做，不要重新讨论）

- **暂停新开 `PKG-*` 批次**，先打通 FRZ-04 关键路径（交接区段里原样保留，直到所有者撤销）。
- 多模型协作改走 GitHub 原生加官方 Action（ENG-15）；ENG-14 停用；ENG-13 只作单机备用。
- **Claude 订阅令牌不集中存放**：不收集成员的订阅令牌，不放进仓库或服务器统一调用。Claude 工位用成员各自 claude.ai 账号里的定时任务；服务器上集中跑 Claude 只用 Console API 密钥。
- **各工位只推自己的分支**，看板与状态放在目标分支；大家共用一个开 PR 的机器人账号，它不能直推 main。
- **额度用完就停下等重置**，不换账号、不硬重试。
- 同意 DeepSeek 读仓库代码。

## 7. 下一步

1. 完成第 1 节的保全与同步。
2. 先修好上面说的 FRZ-03 锁定清单冲突（让测试作者做），让 main 的 `agents-ci` 回到绿。
3. 继续 FRZ-04 实现，直到 21 个锁定文件全绿；在分支上提交并开 PR；跑完整 `pnpm accept` 留 TR；`task set --status passed`；登记 `XR-FRZ-04`（`--kind review`，实现方 claude）。
4. FRZ-09 已由云端会话推进中（见第 5 节），除非所有者让你接手，否则不碰。
5. 更新 `HANDOVER.md` 第一个区段（15 行以内），删掉其中指向本文件的那一行。

## 8. 禁忌

- `tools/eng/github/`、`.github/`、三批 `locks-eng15-*` 锁定测试只能经所有者批准的 PR 改。
- FRZ-04 合拢前不重启 `stack`（它会把迁移应用到真实开发库）。
- 未接真库或 UI 的功能点不标 `verified`；交叉评审通过前不把任务标 `completed`。
