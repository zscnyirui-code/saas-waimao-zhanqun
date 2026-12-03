# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 61 |
| 就绪 | 12 |
| 外部阻塞 | 7 |
| 已通过 | 8 |
| 已完成 | 66 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 129。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000250 | 2026-12-03T02:16:49.208Z | manual |  | fix(FIX-M-J4): 金丝雀终态与非法指标回滚、EXPAND 词法判定与双写开关查库、启动守卫接入 local-server（移植自 PR #22）；登记 XR-FIX-M-J4、FU-M-J4-BOOT |
| CP-000249 | 2026-12-03T01:07:50.575Z | manual |  | review(XR-M-I6): M-I6 交叉评审 CHANGES_REQUESTED，退回 M-I6，登记 FIX-M-I6 |
| CP-000248 | 2026-12-03T00:53:21.687Z | manual |  | review(XR-M-J5): M-J5 交叉评审 CHANGES_REQUESTED，退回 M-J5，登记 FIX-M-J5 |
| CP-000247 | 2026-12-03T00:38:38.591Z | manual |  | review(XR-M-J4): M-J4 交叉评审 CHANGES_REQUESTED，退回 M-J4，登记 FIX-M-J4 |
| CP-000246 | 2026-12-03T00:21:26.347Z | manual |  | review(XR-M-J3): M-J3 交叉评审 CHANGES_REQUESTED，退回 M-J3，登记 FIX-M-J3 |
| CP-000245 | 2026-12-03T00:04:45.979Z | manual |  | fix(FIX-FRZ-06): 修复 FRZ-06 交叉评审与安全复核发现，登记 XR-FIX-FRZ-06 |
| CP-000244 | 2026-12-02T23:25:59.131Z | manual |  | review(XR-FRZ-06): FRZ-06 交叉评审 CHANGES_REQUESTED，退回 FRZ-06，登记 FIX-FRZ-06 |
| CP-000243 | 2026-12-02T22:56:48.643Z | manual |  | feat(FRZ-09): 应用骨架——后台本机登录与空首页、官网与运营台骨架、买家站点与渲染器本机启动；健康检查改 app_auth 探库 |
| CP-000242 | 2026-12-02T22:10:03.451Z | manual |  | feat(ENG-17): 工位自驱 PR 策略检查认 agents-auto 标记，绑定工位身份并保护锁定清单 |
| CP-000241 | 2026-12-02T17:13:05.528Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000161 | 2026-12-03T02:23:48.484Z | FU-M-J4-BOOT | fu-m-j4-boot | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fu-m-j4-boot-tests.json && pnpm --filter @platform/admin --filter @platform/www --filter @platform/ops run test && pnpm --filter @platform/admin --filter @platform/www --filter @platform/ops exec tsc --noEmit -p ." |
| TR-000160 | 2026-12-03T02:16:22.263Z | FIX-M-J4 | fix-m-j4 | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-j4-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-j4-prereview-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-m-j4-tests.json && pnpm --filter @platform/migration-auditor run test && pnpm --filter @platform/local-server run test && pnpm --filter @platform/migration-auditor --filter @platform/local-server exec tsc --noEmit -p ." |
| TR-000159 | 2026-12-03T01:07:35.615Z | XR-M-I6 | xr-m-i6-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/M-I6-cross-review.md && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-m-i6-tests.json && pnpm --filter @platform/growth-ops run test && cd packages/growth-ops && pnpm exec vitest run --dir ../../docs/engineering/reviews/m-i6" |
| TR-000158 | 2026-12-03T00:53:07.013Z | XR-M-J5 | xr-m-j5-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/M-J5-cross-review.md && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-m-j5-tests.json && pnpm --filter @platform/oss-governance run test && cd packages/oss-governance && pnpm exec vitest run --dir ../../docs/engineering/reviews/m-j5" |
| TR-000157 | 2026-12-03T00:38:22.290Z | XR-M-J4 | xr-m-j4-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/M-J4-cross-review.md && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-m-j4-tests.json && pnpm --filter @platform/migration-auditor run test && cd packages/migration-auditor && pnpm exec vitest run --dir ../../docs/engineering/reviews/m-j4" |
| TR-000156 | 2026-12-03T00:21:04.999Z | XR-M-J3 | xr-m-j3-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/M-J3-cross-review.md && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-m-j3-tests.json && pnpm --filter @platform/launch-readiness run test" |
| TR-000155 | 2026-12-02T23:59:30.509Z | FIX-FRZ-06 | fix-frz06 | pass | sh -c "pnpm --filter @platform/adapters exec vitest run && pnpm --filter @platform/orchestration exec vitest run && cd apps/storefront-worker && pnpm exec vitest run && cd ../admin && pnpm exec vitest run" |
| TR-000154 | 2026-12-02T23:25:15.978Z | XR-FRZ-06 | xr-frz06-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/FRZ-06-cross-review.md && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-frz06-full-contract-tests.json && pnpm --filter @platform/adapters exec vitest run" |
| TR-000153 | 2026-12-02T22:50:04.105Z | FRZ-09 | frz09-apps | pass | sh -c "cd apps/admin && pnpm exec vitest run && cd ../www && pnpm exec vitest run && cd ../ops && pnpm exec vitest run && cd ../storefront-worker && pnpm exec vitest run && cd ../renderer && pnpm exec vitest run && cd ../../packages/i18n && pnpm exec vitest run && cd ../.. && for f in .eng/test-locks/locks-frz09-*.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| exit 1; done" |
| TR-000152 | 2026-12-02T22:09:41.414Z | ENG-17 | acceptance | pass | node --test tools/eng/tests/eng17-auto-pr.test.mjs tools/eng/tests/eng15-github-plan.test.mjs tools/eng/tests/eng15-github-trust.test.mjs tools/eng/tests/eng15-github-paths.test.mjs |
<!-- eng:auto:end -->
