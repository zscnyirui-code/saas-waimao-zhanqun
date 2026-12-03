# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 63 |
| 就绪 | 26 |
| 进行中 | 1 |
| 外部阻塞 | 13 |
| 已通过 | 15 |
| 已完成 | 78 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 122。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000270 | 2026-12-03T09:37:48.580Z | manual |  | FIX-FRZ-06-B 通过：未设档位生产失败关闭、签名密钥校验、requestId 规范化；登记 XR-FIX-FRZ-06-B、FU-FRZ-06-SEEDS |
| CP-000269 | 2026-12-03T09:16:09.668Z | manual |  | FU-FRZ-09-A 通过：验证码表与会话表上限、CLI 拒符号链接；登记 XR-FU-FRZ-09-A |
| CP-000268 | 2026-12-03T09:15:51.224Z | manual |  | XR-ENG-16 要求修改（高2 中2）、XR-C1-VAR 通过；登记 FIX-ENG-16 |
| CP-000267 | 2026-12-03T09:15:33.878Z | manual |  | XR-ENG-19（高2 中2）、XR-ENG-18（中1）交叉评审均要求修改；登记 FIX-ENG-19、FIX-ENG-18、B-018 |
| CP-000266 | 2026-12-03T09:15:02.537Z | manual |  | XR-FIX-FRZ-06、XR-FIX-M-J5 要求修改，XR-FRZ-09 通过；登记 FIX-FRZ-06-B、FIX-M-J5-F、FU-FRZ-09-A、B-017（在最新 main 上重放） |
| CP-000261 | 2026-12-03T08:53:10.201Z | manual |  | XR-ENG-17 交叉评审 APPROVED（TR-000195），ENG-17 完成，登记 FU-ENG-17-DOCS（在含 #41 的 main 上重放） |
| CP-000260 | 2026-12-03T08:35:55.437Z | manual |  | 接续 PR #14：C1-VAR、DSN-BLK 通过（TR-000190..TR-000193、TR-000194），待 XR-C1-VAR |
| CP-000259 | 2026-12-03T08:21:02.111Z | manual |  | FIX-M-I6-C 通过（TR-000189），登记 XR-FIX-M-I6-C、FU-M-I6-PDF-NORMALIZE（在含 #34 的 main 上重放） |
| CP-000258 | 2026-12-03T08:16:02.860Z | manual |  | 合入最新 main（ENG-18/19）后重放三项裁定的工程记录，accept 82/82 |
| CP-000257 | 2026-12-03T08:00:31.946Z | manual |  | ENG-19 标为 passed（TR-000181） |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000205 | 2026-12-03T09:37:31.146Z | FIX-FRZ-06-B | fix-frz06b | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-frz-06-b-tests.json && pnpm --filter @platform/adapters exec vitest run && PLATFORM_DB_ONLY_RANGE=0001-0006 pnpm --filter @platform/local-server exec vitest run && pnpm --filter @platform/orchestration exec vitest run && pnpm --filter @platform/storefront-worker exec vitest run && pnpm --filter @platform/trade-payments exec vitest run" |
| TR-000204 | 2026-12-03T09:33:23.713Z | FIX-FRZ-06-B | fix-frz06b | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-frz-06-b-tests.json && pnpm --filter @platform/adapters exec vitest run && PLATFORM_DB_ONLY_RANGE=0001-0006 pnpm --filter @platform/local-server exec vitest run && pnpm --filter @platform/orchestration exec vitest run && pnpm --filter @platform/storefront-worker exec vitest run" |
| TR-000203 | 2026-12-03T09:16:08.897Z | FU-FRZ-09-A | fu-frz09a | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fu-frz-09-a-tests.json && for f in .eng/test-locks/*.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| exit 1; done && cd packages/adapters && pnpm exec vitest run && cd ../../apps/admin && pnpm exec vitest run && cd ../renderer && pnpm exec vitest run" |
| TR-000202 | 2026-12-03T09:15:49.550Z | XR-C1-VAR | xr-c1var-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/C1-VAR-cross-review.md && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-c1-var-tests.json >/dev/null && pnpm --filter @platform/sitespec exec vitest run && pnpm --filter @platform/renderer exec vitest run && pnpm --filter @platform/editor-engine exec vitest run && pnpm --filter @platform/guards exec vitest run" --actor claude |
| TR-000201 | 2026-12-03T09:15:40.796Z | XR-ENG-16 | xr-eng16-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/ENG-16-cross-review.md && test -f .eng/evidence/TR-000179.log && bash -n infra/deploy/deploy.sh && bash -n infra/deploy/server-init.sh" --actor claude |
| TR-000200 | 2026-12-03T09:15:31.683Z | XR-ENG-19 | xr-eng19-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/ENG-19-cross-review.md && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-eng19-tests.json >/dev/null && node --test tools/eng/tests/eng19-claimed-pr.test.mjs" --actor claude |
| TR-000199 | 2026-12-03T09:15:31.193Z | XR-ENG-18 | xr-eng18-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/ENG-18-cross-review.md && node tools/eng/collab.mjs verify-tests .eng/test-locks/ENG-18-tests.json >/dev/null && node --test tools/eng/tests/eng18-remote-claims.test.mjs" --actor claude |
| TR-000198 | 2026-12-03T09:14:59.683Z | XR-FRZ-09 | xr-frz09-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/FRZ-09-cross-review.md && for f in .eng/test-locks/locks-frz09-*.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| exit 1; done && cd apps/admin && pnpm exec vitest run && cd ../www && pnpm exec vitest run && cd ../ops && pnpm exec vitest run && cd ../storefront-worker && pnpm exec vitest run && cd ../renderer && pnpm exec vitest run && cd ../../packages/i18n && pnpm exec vitest run" --actor claude |
| TR-000197 | 2026-12-03T09:14:44.483Z | XR-FIX-M-J5 | xr-fix-m-j5-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-M-J5-cross-review.md && for f in ; do node tools/eng/collab.mjs verify-tests .eng/test-locks/$f >/dev/null \|\| exit 1; done && pnpm --filter @platform/oss-governance exec vitest run" --actor claude |
| TR-000196 | 2026-12-03T09:14:30.753Z | XR-FIX-FRZ-06 | xr-fix-frz06-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-FRZ-06-cross-review.md && for f in locks-frz06-full-contract-tests locks-fix-frz06-tests locks-fix-frz06-round2-tests; do node tools/eng/collab.mjs verify-tests .eng/test-locks/$f.json >/dev/null \|\| exit 1; done && pnpm --filter @platform/adapters exec vitest run && pnpm --filter @platform/orchestration exec vitest run && pnpm --filter @platform/storefront-worker exec vitest run" --actor claude |
<!-- eng:auto:end -->
