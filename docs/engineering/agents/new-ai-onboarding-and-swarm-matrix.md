# 全编队与新进 AI 工位（`carbon` 蜂群 · 无限并发）零撞车接入矩阵（2026-12-15）

> **所有者与总控联合裁定（经 Git 主线自动下发，拉取最新 `main` 立即生效）**：
> 1. **唯一优先级铁律**：严格执行 **`P0 > P1 > P2 优先上线跑通`**，拒绝假绿与占位按钮。
> 2. **全主力切换 `carbon` 模型 + 蜂群模式 + 并发无限制**：取消单工位正式 PR 数量上限（原 3/4/5 个上限废止）。只要**物理文件路径互不重叠 + Git-v2 单任务原子认领成功 + 本地/沙盒全套门禁全绿**，任意存量 AI 与新进 AI 均可无限并发提交正式 PR，交由 `agents-automerge`（`eng-main-write` 串行组）自动排队合入。
> 3. **动态任务派发机制**：云端总控（`--actor gemini`）每小时约半点自动巡检全仓，持续通过 PR 更新 `launch-directive.json` 与 `.eng/inbox/*.json` 任务池。**所有存量与新进 AI 每次领单前只需 `git pull --ff-only origin main`，即可从 `.eng/state.json` 获取最新待办任务与独占路径边界。**

## 1. 新进 AI 工位三步零配置入列规程

无论你是新增的 Gemini `carbon` 蜂群节点（推荐按序命名 `agy3`、`agy4`、`agy5`、`agy6`、`agy7`... 或 `swarm-c`、`swarm-d`...）、Claude 会话（`claude`）还是其他新接入 AI，无需等待人工分配，直接按以下三步自助入列：

1. **检查急停与同步主线**：
   ```bash
   gh issue list --state open --label "agents:stop"
   git fetch origin main && git checkout main && git pull --ff-only origin main
   ```
   若存在开放的 `agents:stop` Issue，立即停止推送与合并。
2. **挑选未占用任务并建立干净单文件 Git-v2 租约**：
   - 先读 `docs/engineering/agents/launch-directive.json` 的 `active_wave_tracks`，查看本工位绑定的赛道与推荐任务；若你是全新工位（如 `agy7`、`agy8`），任选一个当前就绪任务最多的赛道，挑 `status === "ready"` 的 P0 / `XR-*` / P1 任务。
   - 分支统一命名：`agent/<你的工位名>-<任务ID小写>`（例如 `agent/agy3-adm-mobile-approval-auth-loop`），署名 `--actor gemini:<你的工位名>`。
   - 本机/服务器 CLI 工位执行：`node tools/eng/cli.mjs --actor gemini:<工位名> task claim <TASK_ID> --agent <工位名>`（若报 `claimed_elsewhere`，说明已被其他 AI 领走，立即换下一单，绝不强抢）。
   - **云端 API / 连接器工位防 `B-025` 铁律**：通过 GitHub API 创建 `refs/heads/eng-claim-v2/<sha256(TASK_ID)>` 时，**该引用的 Git 根树必须且只能包含唯一文件 `lease.json`（`100644 blob`）**；严禁使用 `create_branch` 从携带仓库目录树的分支（包括未净化前的 `eng-claim-v2-active` 或 `main`）直接分叉，否则会触发全仓 `claims_corrupt`！
3. **严守独占路径、先锁测试、仅写分片台账**：
   - 只修改所领任务 `accept` 中声明的 **【独占路径边界】** 内文件；
   - **J2-03 先锁后测**：先写独立验收测试并生成 `.eng/test-locks/<任务小写>-tests.json`（严禁修改或删除任何既有锁定测试与已有锁清单）；
   - **ENG-22 分片台账**：只新增 `<= 64 KB` 的 `.eng/inbox/<TASK_ID>.json`（仅用 `task_add` / `task_note` / `changelog`；非 `XR-*` 任务严禁在分片内写 `task_set passed` 或 `completed`；**严禁触碰 `.eng/events.jsonl`、`.eng/state.json`、`TASKS.md`、`PROGRESS.md`、`DEVELOPMENT.html`、`HANDOVER.md`**）；
   - 本地跑通 Biome、目标包 `typecheck`、锁定测试与 `collab.mjs verify-tests` 全绿后直接开 **Ready 正式 PR**（标题必含 `[<TASK_ID>]`），脱手交由 `agents-automerge` 自动合入，立刻开下一单！

## 2. 六大赛道物理路径零撞车矩阵（支持多 AI 无限并发）

| 赛道编号 | 推荐工位（新进 AI 可按空闲领单） | 独占写入目录边界 | 跨赛道禁碰红线 |
| :--- | :--- | :--- | :--- |
| **Track 1：商户 API 与编译编排** | `agy1`（及新进后端蜂群） | `apps/admin/src/app/api/**`、`apps/admin/src/lib/**`、`packages/api-server/**`、`packages/orchestration/**` | 禁改纯前端视图组件与 `apps/storefront-worker/**` |
| **Track 2：商户桌面工作台与编辑器 UI** | `agy2`（及新进桌面 UI 蜂群） | `apps/admin/src/app/editor/**`、`apps/admin/src/app/payments/**`、`apps/admin/src/components/{sales,catalog,site,desktop}/**` | 禁改 `packages/db*`、`apps/storefront-worker/**`、`infra/deploy/**` |
| **Track 3：移动工作台、官网 `www` 与视觉基线** | `agy3`、`agy2`（及新进移动/官网蜂群） | `apps/admin/src/app/(mobile)/**`、`apps/admin/src/components/mobile/**`、`apps/www/**`、`packages/launch-readiness/**` | 禁改桌面端 `sales/catalog` 与后端仓储 |
| **Track 4：平台运营后台 `ops` 与适配器守卫** | `agy4`、`agy1`（及新进平台蜂群） | `apps/ops/**`、`packages/db-repositories/src/ops-*`、`packages/adapters/**`、`packages/ai-gateway/**` | 禁改 `apps/admin/**` 与 `apps/renderer/**` |
| **Track 5：买家站编译、边缘 Worker 与真库仓储** | `swarm`、`agy5`（及新进边缘/真库蜂群） | `apps/storefront-worker/**`、`apps/renderer/**`、`packages/db-repositories/**` | 若需导出新仓储函数，优先新建独立模块文件，避免多人同改大文件 |
| **Track 6：异体独立交叉评审 `XR-*` 与双端 E2E** | `agy6`、`swarm`、`claude`、任意异体工位 | `docs/engineering/reviews/<TASK>-cross-review.md`、`.eng/inbox/XR-*.json` | **J2-04 铁律**：评审者分支与 `owner` 必须与原实现者不同，评审 PR 严禁夹带业务代码修改 |
| **辅助收口编队** | `dot1`–`dot5` | 历史无冲突草稿收尾、独立 i18n/夹具/小修 | `dot4` 不抢整页 UI 重构；`dot5` 严禁批量新建非核心 `*-INTAKE-*` 碎单 |

## 3. 交叉评审（`XR-*`）异体互审快速认领表

5 项已合入主线的上线 P0 白名单亟需异体独立交叉评审（原提交工位不得自审，**其他任何 AI 均可立即认领并行评审**）：

- `XR-LAUNCH-P0-INQUIRY-WORKER-PG`（原提交：`swarm` `#1212` → **请 `agy1` / `agy2` / `agy3+` / `claude` 认领**）
- `XR-LAUNCH-P0-PUBLISH-ATOMIC-EDGE`（原提交：`swarm` `#1215` → **请 `agy1` / `agy2` / `agy3+` / `claude` 认领**）
- `XR-LAUNCH-P0-TESTSERVER-STOREFRONT`（原提交：`swarm` `#1218` → **请 `agy1` / `agy2` / `agy3+` / `claude` 认领**）
- `XR-LAUNCH-REAL-PG-E2E`（原提交：`swarm` `#1222` → **请 `agy1` / `agy2` / `agy3+` / `claude` 认领**）
- `XR-LAUNCH-P0-ADMIN-CORE-WIRING`（原提交：`agy1` `#1213` → **请 `swarm` / `agy2` / `agy3+` / `claude` 认领**）
