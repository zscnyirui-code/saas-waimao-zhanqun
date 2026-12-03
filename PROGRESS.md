# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 62 |
| 就绪 | 29 |
| 进行中 | 2 |
| 外部阻塞 | 8 |
| 已通过 | 21 |
| 已完成 | 69 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 122。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000262 | 2026-12-03T09:55:13.102Z | manual |  | C1-BLK2 第一批通过（TR-000196/197），登记 XR-C1-BLK2、C1-BLK3、FU-C1-BLK2-A；FIX-M-I6-DNS-B 实现完成待所有者裁定锁定用例 |
| CP-000261 | 2026-12-03T08:53:10.201Z | manual |  | XR-ENG-17 交叉评审 APPROVED（TR-000195），ENG-17 完成，登记 FU-ENG-17-DOCS（在含 #41 的 main 上重放） |
| CP-000260 | 2026-12-03T08:35:55.437Z | manual |  | 接续 PR #14：C1-VAR、DSN-BLK 通过（TR-000190..TR-000193、TR-000194），待 XR-C1-VAR |
| CP-000259 | 2026-12-03T08:21:02.111Z | manual |  | FIX-M-I6-C 通过（TR-000189），登记 XR-FIX-M-I6-C、FU-M-I6-PDF-NORMALIZE（在含 #34 的 main 上重放） |
| CP-000258 | 2026-12-03T08:16:02.860Z | manual |  | 合入最新 main（ENG-18/19）后重放三项裁定的工程记录，accept 82/82 |
| CP-000257 | 2026-12-03T08:00:31.946Z | manual |  | ENG-19 标为 passed（TR-000181） |
| CP-000256 | 2026-12-03T08:00:05.089Z | manual |  | ENG-19 领取即授权通过，登记 XR-ENG-19 |
| CP-000255 | 2026-12-03T07:35:55.461Z | manual | ENG-18 | ENG-18 跨分支领取锁通过（TR-000180），登记 XR-ENG-18 |
| CP-000254 | 2026-12-03T07:13:05.469Z | manual |  | ENG-16 测试服务器自动部署核对通过（TR-000179），登记 XR-ENG-16 |
| CP-000253 | 2026-12-03T07:03:09.736Z | manual |  | FIX-M-J3、FIX-M-J4 通过（含 main 版评审余项）；登记 XR-FIX-M-J3/M-J4、FU-M-J4-BOOT |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000197 | 2026-12-03T09:54:35.315Z | C1-BLK2 | renderer-typecheck | pass | npx tsc -p tsconfig.json --noEmit |
| TR-000196 | 2026-12-03T09:54:33.714Z | C1-BLK2 | renderer | pass | npx vitest run |
| TR-000195 | 2026-12-03T08:52:58.805Z | XR-ENG-17 | xr-review | pass | bash -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/ENG-17-cross-review.md && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-eng17-tests.json && node --test tools/eng/tests/eng17-auto-pr.test.mjs tools/eng/tests/eng19*.test.mjs \"tools/eng/tests/eng15-github-*.test.mjs\"" |
| TR-000194 | 2026-12-03T08:35:53.493Z | DSN-BLK | figma-structure-check | pass |  |
| TR-000193 | 2026-12-03T08:35:53.345Z | C1-VAR | typecheck | pass | sh -c "pnpm --filter @platform/sitespec --filter @platform/renderer --filter @platform/editor-engine --filter @platform/guards run typecheck" |
| TR-000192 | 2026-12-03T08:35:47.745Z | C1-VAR | editor-engine+guards | pass | sh -c "pnpm --filter @platform/editor-engine run test && pnpm --filter @platform/guards run test" |
| TR-000191 | 2026-12-03T08:35:44.505Z | C1-VAR | renderer | pass | pnpm --filter @platform/renderer run test |
| TR-000190 | 2026-12-03T08:35:42.517Z | C1-VAR | sitespec | pass | pnpm --filter @platform/sitespec run test |
| TR-000189 | 2026-12-03T08:20:50.506Z | FIX-M-I6-C | core-growth-storage | pass | bash -c "pnpm --filter @platform/core --filter @platform/growth-ops --filter @platform/storage-and-media run typecheck && pnpm --filter @platform/core --filter @platform/growth-ops --filter @platform/storage-and-media run test && for f in .eng/test-locks/locks-fix-m-i6-c*.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| exit 1; done && pnpm gate:secrets" |
| TR-000188 | 2026-12-03T07:38:23.049Z | FIX-FRZ-06-AMT | accept | pass | node -e "const r=require('./.eng/runtime/accept/latest.json');console.log(JSON.stringify(r.summary));process.exit(r.ok?0:1)" |
<!-- eng:auto:end -->
