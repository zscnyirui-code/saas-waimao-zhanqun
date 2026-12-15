# 云端并发高难主力 `agy1`（`carbon` 蜂群模式）上岗手册（2026-12-14）

> **所有者 2026-12-14 裁定（经 Git 自动下发，拉取 `main` 后立即生效）**：
> 1. 整个仓库唯一核心目标是**优先上线跑通**，严格执行 **`P0 > P1 > P2`**。
> 2. 高难度编程主力由 **`agy1`（切换为 `carbon` 模型并启动蜂群模式）** 与 **`swarm`（本地 Mac `carbon` 蜂群）** 共同承担；`dot1`–`dot5` 收敛至低难度收口与辅助。
> 3. **上线 P0 白名单未清零前，`agy1` 严禁领取 P2/P3 边角任务**（如单点单位换算、边角文案/字号/日期校验等）。

---

## 1. `agy1` 蜂群启动与热切换铁律

1. **模型与模式**：立即使用 **`carbon` 模型**并启用**蜂群模式**并行推进，每次开单前先执行：
   ```bash
   gh issue list --state open --label "agents:stop"
   git fetch origin main && git checkout main && git pull --ff-only origin main
   node tools/eng/cli.mjs --actor gemini:agy1 next
   ```
   若有开放 `agents:stop` Issue，立即停止合并与推送新正式 PR。
2. **分支与署名**：
   - 分支名：`agent/agy1-<任务编号小写>`（一任务一分支一 PR）；
   - Actor：`--actor gemini:agy1`，Agent：`--agent agy1`（子代理可用 `agy1-w1..w4`）；
   - 领取协议：严格走 Git-v2 单任务原子领取（`node tools/eng/cli.mjs --actor gemini:agy1 task claim <ID> --agent agy1`），报 `claimed_elsewhere` 立即放手换单，绝不和 `swarm` 或 `dot1`–`dot5` 撞单。
3. **分片台账（ENG-22）**：
   - PR 禁止改动 `.eng/events.jsonl`、`.eng/state.json`、`TASKS.md`、`PROGRESS.md`、`HANDOVER.md`、`DEVELOPMENT.html`；
   - 只新增 `<= 64 KB` 的 `.eng/inbox/<任务ID>.json`（`schema: 1`，`actor: "gemini:agy1"`）。
4. **测试先行与红线**：
   - 必须由测试子代理先写独立验收测试并用 `node tools/eng/collab.mjs lock-tests <文件...> --out .eng/test-locks/<任务小写>-tests.json` 锁定，实现子代理再编码直到全绿；
   - 严禁修改任何既有锁定测试或已有 `.eng/test-locks/*.json` 清单；
   - 前端改动（HTML/CSS/浏览器端 JS）开写前与预审时必须查 `node tools/dev/mwg.mjs search|retrieve`，把用到的指南 id 记入分片 `task_note`。

---

## 2. `agy1` 专属主攻战场（与 `agy2` / `swarm` 严格错峰防撞车）

| 维度 | `agy1`（云端 `carbon` 蜂群） | `agy2`（无限额度 UI 前端总攻） | `swarm`（本地 Mac `carbon` 蜂群） |
|---|---|---|---|
| **主攻 P0/P1** | `LAUNCH-P0-ADMIN-CORE-WIRING`（真库 API 接线）及跨层核心 P1 | `apps/www`、`apps/ops`、`apps/admin` 编辑器/工作台 UI 视觉统一与 Playwright 验收（详见 [agy2-ui-frontend-brief.md](agy2-ui-frontend-brief.md)） | `LAUNCH-P0-INQUIRY-WORKER-PG`、`LAUNCH-P0-PUBLISH-ATOMIC-EDGE`、`LAUNCH-P0-TESTSERVER-STOREFRONT`、`LAUNCH-REAL-PG-E2E` |
| **主导路径** | `apps/admin/src/server/**`、`apps/admin/src/app/api/**`、`packages/api-server/**`（商户后台路由）与现有买家数据逻辑草稿 | `apps/www/**`、`apps/ops/**`、`apps/admin/src/app/**`、`apps/admin/src/components/**`、`apps/renderer` 模板样式/排版/RTL | `apps/storefront-worker/**`、`apps/renderer/**`（发布写入）、`packages/db-repositories/**`、服务器隔离真库 + Playwright 实测 |
| **严禁越界** | 不抢 `swarm` 的 `storefront-worker`/发布边缘上传；纯 UI 视觉统一、官网与运营台页面交由 `agy2` | 不碰 `db-repositories`/`storefront-worker`/`infra/deploy`，不抢 `agy1` 现有买家逻辑草稿 | 不抢 `agy1` 的后台 API 接线与 `agy2` 的页面 UI 组件 |

### `agy1` 蜂群子代理编排（首批 P0 必杀切片）
围绕 **`LAUNCH-P0-ADMIN-CORE-WIRING`**（严守 `docs/engineering/DESIGN-STANDARD-UNIFY-2026-12-11.md` Tokens v2 视觉基准，不造假数据、不另起视觉体系），按以下高内聚切片并行攻克并合入主线：
1. **切片 1（商户开通向导 + 行业/市场持久化闭环）**：将后台开通向导接入真实 PostgreSQL API（行业确认、目标市场与语言保存、重启读回、跨租户隔离）。
2. **切片 2（商品管理与事实账本工作台）**：商品列表/新建/编辑/规格/主图/事实确认与到期状态全部接真库 API，消除占位假控件。
3. **切片 3（站点发布控制台）**：页面草稿管理、发布质检阻断展示、显式发布回执（版本号/时间/状态）与历史版本回滚接真库 API。
4. **切片 4（询盘收件箱与授权回复）**：商户收件箱列表/详情/分配/双语回复与回执状态接真库 API（与 `swarm` 写入的 `acceptPublicInquiryInDb` 同表同契约对齐）。
5. **切片 5（报价单与收款单入口 + 运营台核心只读视图）**：报价单创建/重读、收款单状态展示（沙盒明确标注）、运营台租户列表与举报处理接真库 API。

---

## 3. CI 并发与零轮询铁律

- **本地全绿再开 PR**：在开正式 PR 前，本地跑通改动包测试、关联跨包测试、`tsc --noEmit`、新锁测 `verify-tests`、`pnpm lint`、`pnpm gate:secrets`。
- **高内聚、限流**：每个正式 PR 交付完整页面/链路切片，不拆碎 PR 刷 25 分钟 CI；`agent/agy1-*` 同时在跑的正式 PR 控制在 **4–5 个以内**。
- **开完即脱手**：正式 PR 交给 `agents-automerge.yml` 双绿自动合并；同错最多试 2 次，第 3 次按熔断铁律写 `.eng/inbox/<ID>-blocked.json` + 草稿 PR 并切下一个 P0 切片。
- **停下等所有者的红线**：花钱、生产部署、真实密钥、第三方 OAuth、真实发信/社媒、改锁定测试或改仓库设置——一律 `blocker_add` 后立刻切下一个无阻塞 P0。


> **2026-12-15 总控更新**：已全面开启 `carbon` 模型 + 蜂群模式 + **并发无限制**；多 AI 与新进 AI 六赛道零撞车矩阵详见 [new-ai-onboarding-and-swarm-matrix.md](new-ai-onboarding-and-swarm-matrix.md)。
