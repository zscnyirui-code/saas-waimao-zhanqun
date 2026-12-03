# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 63 |
| 就绪 | 23 |
| 进行中 | 1 |
| 外部阻塞 | 10 |
| 已通过 | 17 |
| 已完成 | 70 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 122。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000262 | 2026-12-03T08:52:22.452Z | manual |  | XR-FRZ-09 交叉评审通过（APPROVED，低 6），登记 FU-FRZ-09-A |
| CP-000261 | 2026-12-03T08:35:30.410Z | manual |  | XR-FIX-FRZ-06、XR-FIX-M-J5 交叉评审完成（均 CHANGES_REQUESTED），登记 FIX-FRZ-06-B、FIX-M-J5-F、B-017（在含 #39 的 main 上重放） |
| CP-000259 | 2026-12-03T08:21:02.111Z | manual |  | FIX-M-I6-C 通过（TR-000189），登记 XR-FIX-M-I6-C、FU-M-I6-PDF-NORMALIZE（在含 #34 的 main 上重放） |
| CP-000258 | 2026-12-03T08:16:02.860Z | manual |  | 合入最新 main（ENG-18/19）后重放三项裁定的工程记录，accept 82/82 |
| CP-000257 | 2026-12-03T08:00:31.946Z | manual |  | ENG-19 标为 passed（TR-000181） |
| CP-000256 | 2026-12-03T08:00:05.089Z | manual |  | ENG-19 领取即授权通过，登记 XR-ENG-19 |
| CP-000255 | 2026-12-03T07:35:55.461Z | manual | ENG-18 | ENG-18 跨分支领取锁通过（TR-000180），登记 XR-ENG-18 |
| CP-000254 | 2026-12-03T07:13:05.469Z | manual |  | ENG-16 测试服务器自动部署核对通过（TR-000179），登记 XR-ENG-16 |
| CP-000253 | 2026-12-03T07:03:09.736Z | manual |  | FIX-M-J3、FIX-M-J4 通过（含 main 版评审余项）；登记 XR-FIX-M-J3/M-J4、FU-M-J4-BOOT |
| CP-000252 | 2026-12-03T04:44:38.795Z | manual |  | FIX-M-I6-B 通过：保留地址段、多语言文件与嗅探、脱敏误遮与截断残留、告警零宽全角、Webhook 仅 https 与拦截审计（无真实网络与对象存储验证） |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000192 | 2026-12-03T08:52:05.712Z | XR-FRZ-09 | xr-frz09-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/FRZ-09-cross-review.md && for f in .eng/test-locks/locks-frz09-*.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| exit 1; done && cd apps/admin && pnpm exec vitest run && cd ../www && pnpm exec vitest run && cd ../ops && pnpm exec vitest run && cd ../storefront-worker && pnpm exec vitest run && cd ../renderer && pnpm exec vitest run && cd ../../packages/i18n && pnpm exec vitest run" |
| TR-000191 | 2026-12-03T08:35:04.261Z | XR-FIX-M-J5 | xr-fix-m-j5-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-M-J5-cross-review.md && for f in locks-fix-m-j5-round2-tests.json locks-fix-m-j5-round3-tests.json locks-fix-m-j5-round4-tests.json locks-fix-m-j5-round5-tests.json locks-fix-m-j5-tests.json locks-m-j5-tests.json ; do node tools/eng/collab.mjs verify-tests .eng/test-locks/$f >/dev/null \|\| exit 1; done && pnpm --filter @platform/oss-governance exec vitest run" |
| TR-000190 | 2026-12-03T08:34:49.973Z | XR-FIX-FRZ-06 | xr-fix-frz06-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-FRZ-06-cross-review.md && for f in locks-frz06-full-contract-tests locks-fix-frz06-tests locks-fix-frz06-round2-tests; do node tools/eng/collab.mjs verify-tests .eng/test-locks/$f.json >/dev/null \|\| exit 1; done && pnpm --filter @platform/adapters exec vitest run && pnpm --filter @platform/orchestration exec vitest run && pnpm --filter @platform/storefront-worker exec vitest run" |
| TR-000189 | 2026-12-03T08:20:50.506Z | FIX-M-I6-C | core-growth-storage | pass | bash -c "pnpm --filter @platform/core --filter @platform/growth-ops --filter @platform/storage-and-media run typecheck && pnpm --filter @platform/core --filter @platform/growth-ops --filter @platform/storage-and-media run test && for f in .eng/test-locks/locks-fix-m-i6-c*.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| exit 1; done && pnpm gate:secrets" |
| TR-000188 | 2026-12-03T07:38:23.049Z | FIX-FRZ-06-AMT | accept | pass | node -e "const r=require('./.eng/runtime/accept/latest.json');console.log(JSON.stringify(r.summary));process.exit(r.ok?0:1)" |
| TR-000187 | 2026-12-03T07:38:19.636Z | FIX-M-I6-CI | growth-ops | pass | pnpm test |
| TR-000186 | 2026-12-03T07:38:14.014Z | FIX-M-I6-DNS | crm-inquiries | pass | pnpm test |
| TR-000185 | 2026-12-03T07:38:12.008Z | FIX-FRZ-06-AMT | storefront-worker | pass | pnpm test |
| TR-000184 | 2026-12-03T07:38:09.387Z | FIX-FRZ-06-AMT | orchestration | pass | pnpm test |
| TR-000183 | 2026-12-03T07:38:07.190Z | FIX-FRZ-06-AMT | adapters | pass | pnpm test |
<!-- eng:auto:end -->
