# UI 前端总攻主力 `agy2`（无限额度）上岗手册（2026-12-15）

> **所有者 2026-12-15 裁定（经 Git 自动下发，拉取 `main` 后立即生效）**：
> 1. 整个仓库唯一核心目标是**优先上线跑通**，严格执行 **`P0 > P1 > P2`**。
> 2. 新加入的无限额度 AGY 写作者 **`agy2`** 全面承接 **UI 前端总攻与全站浏览器视觉验收**，与 `agy1`（后台 API 接线 + 买家功能逻辑）、`swarm`（真库 PG 18.7 / 发布原子性 / 端到端）、`dot1`–`dot5`（低难度收口与辅助）严格错峰零撞车。
> 3. **上线 P0 白名单未清零前，`agy2` 严禁提交 P2/P3 边角碎 PR**（受 ENG-25 档位 A 硬门禁约束；P0 / P1 / `XR-*` 正常放行）。

---

## 1. `agy2` 启动与固定循环铁律

1. **开工前必读（按顺序）**：
   - [AGENTS.md](../../../AGENTS.md)、[CLAUDE.md](../../../CLAUDE.md)、[AGENTS-ON-GITHUB.md](../AGENTS-ON-GITHUB.md)（重点 §3.16–3.21）；
   - [DESIGN-STANDARD-UNIFY-2026-12-11.md](../DESIGN-STANDARD-UNIFY-2026-12-11.md)（Tokens v2 视觉唯一基准，严禁另起视觉体系或造假数据）；
   - [launch-directive.json](launch-directive.json) 与 [agy1-carbon-swarm-brief.md](agy1-carbon-swarm-brief.md)。
2. **每次开工固定命令**：
   ```bash
   gh issue list --state open --label "agents:stop"
   git fetch origin main && git checkout main && git pull --ff-only origin main
   node tools/eng/cli.mjs --actor gemini:agy2 next
   ```
   若存在任何开放 `agents:stop` Issue，立即停止合并与推送新正式 PR。
3. **分支、署名与领取**：
   - 分支名：`agent/agy2-<任务编号小写>`（一任务一分支一 PR）；PR 标题写 `[<任务ID>]`；
   - Actor：`--actor gemini:agy2`，Agent：`--agent agy2`（子代理可用 `agy2-w1..w4`）；
   - 原子领取：`node tools/eng/cli.mjs --actor gemini:agy2 task claim <ID> --agent agy2`；报 `claimed_elsewhere` 立即放手换单，绝不抢占其他工位正在推进的任务。
4. **分片台账（ENG-22）**：
   - PR 严禁改动 `.eng/events.jsonl`、`.eng/state.json`、`TASKS.md`、`PROGRESS.md`、`HANDOVER.md`、`DEVELOPMENT.html`；
   - 只新增 `<= 64 KB` 的 `.eng/inbox/<任务ID>.json`（`schema: 1`，`actor: "gemini:agy2"`）。

---

## 2. `agy2` 专属 UI 战场与防撞车边界

| 工位 | 核心定位 | 主导路径 | 严格避让 |
|---|---|---|---|
| **`agy2`（UI 前端总攻）** | 全站 UI 视觉统一、交互闭环、无障碍与 Playwright 浏览器验收 | `apps/www/**`、`apps/ops/**`、`apps/admin/src/app/**`、`apps/admin/src/components/**`、`apps/renderer` 模板样式/排版/RTL | 不改 `packages/db-repositories/**`、`apps/storefront-worker/**`、`infra/deploy/**`；不抢 `agy1` 现有草稿占用的买家数据逻辑（`C5/C7/C10/D1/D5`） |
| `agy1` | 后台 API 接线 + 买家端逻辑 | `apps/admin/src/server/**`、`apps/admin/src/app/api/**`、现有买家逻辑草稿 | 纯 UI 视觉统一、编辑器交互、官网与运营台界面交由 `agy2` |
| `swarm` | 真库 PG 18.7 / 发布原子性 / E2E | `packages/db-repositories/**`、`apps/storefront-worker/**`、`apps/renderer` 发布写入、真库 E2E | 不改 `apps/admin`、`apps/ops`、`apps/www` 页面组件 |
| `dot4` | 低难度 UI 辅助 | 历史草稿收尾（`#688`、`#563`）、零散文案/夹具小修 | 不抢整站重构与跨页设计体系统一 |

### 推荐推进批次（按上线价值从高到低）
1. **批次 1（零冲突立即可干）**：`apps/www`（官网首页/功能/模板/定价/费率/入驻 `/join`/案例/帮助/状态页）与 `apps/ops`（登录/2FA/租户详情/工单详情/运营面板）对照 Tokens v2 视觉统一、三态（loading / empty / error）、移动端响应与键盘无障碍。
2. **批次 2（最高上线感知）**：`apps/admin` 商户后台编辑器与工作台 P0/P1 UI 闭环（如就绪的 `ADM-EDITOR-*`、`ADM-CRM-*`、`ADM-ASSET-*`、站点域名/主题/排期回滚及 `apps/admin/src/app/mobile/**` 移动端工作台）。
3. **批次 3（无限额度专属优势）**：`apps/renderer` 买家站模板样式/多语种/RTL 排版，以及 Playwright 桌面（1440px）+ 移动（390px）全链路真实渲染截图与控制台零报错验收。

---

## 3. 前端硬规程、测试先行与 CI 节流阀

1. **Modern Web Guidance 必查**：凡涉及 HTML/CSS/浏览器端 JS，动手前与预审时必须查本地离线指南 `node tools/dev/mwg.mjs search|retrieve`（禁止 `npx`），并把用到的指南 id 写进分片 `task_note`。
2. **测试先行（J2-03）**：先写独立验收测试并锁定 `node tools/eng/collab.mjs lock-tests <文件...> --out .eng/test-locks/<任务小写>-tests.json`，再写实现直到全绿；严禁修改任何既有锁定测试或已有 `.eng/test-locks/*.json` 清单，严禁擅改受保护路径（`.github/`、`tools/`、`infra/deploy/`、根 `package.json` 等）。
3. **高内聚 + 并发限流**：在本地跑通改动包测试、`tsc --noEmit`、`pnpm lint`、`pnpm gate:secrets`、新锁测 `verify-tests` 与 Playwright 浏览器验证后再开正式 PR；每个正式 PR 交付完整页面/交互切片，**同时在跑的正式 PR 控制在 ≤ 3 个**，为 P0 后端留足 CI 并发。
4. **零轮询与熔断（ENG-22/23）**：正式 PR 交给 `agents-automerge.yml` 双绿自动合并，开完立即切回 `main` 领下一单；同错最多试 2 次，第 3 次写 `.eng/inbox/<ID>-blocked.json` + 草稿 PR 并切轨。
5. **停下等所有者的红线**：花钱、生产部署、真实密钥、第三方 OAuth、真实发信/社媒、改锁定测试或改仓库设置——一律 `blocker_add` 后立刻切下一个无阻塞 P0/P1。


> **2026-12-15 总控更新**：已全面开启 `carbon` 模型 + 蜂群模式 + **并发无限制**；多 AI 与新进 AI 六赛道零撞车矩阵详见 [new-ai-onboarding-and-swarm-matrix.md](new-ai-onboarding-and-swarm-matrix.md)。
