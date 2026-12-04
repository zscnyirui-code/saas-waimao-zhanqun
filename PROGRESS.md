# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 62 |
| 就绪 | 39 |
| 进行中 | 2 |
| 外部阻塞 | 15 |
| 已通过 | 22 |
| 已完成 | 84 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 122。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000287 | 2026-12-04T06:39:55.091Z | manual |  | FIX-M-I6-DNS-B（TR-000222..224）、C1-BLK2 第一批（TR-000225..227）通过；在最新 main 上重放 |
| CP-000286 | 2026-12-03T11:14:25.255Z | manual |  | C3-PUCK-C 通过（合并上游后重放） |
| CP-000285 | 2026-12-03T11:14:09.471Z | manual |  | C3-PUCK-B 通过（合并上游后重放） |
| CP-000284 | 2026-12-03T11:13:44.948Z | manual |  | C3-PUCK 通过（合并上游后重放） |
| CP-000275 | 2026-12-03T10:58:34.419Z | manual |  | XR-FIX-M-J3 评审完成：CHANGES_REQUESTED，FIX-M-J3 重开，登记 FIX-M-J3-B |
| CP-000274 | 2026-12-03T10:52:03.108Z | manual |  | XR-FIX-FRZ-09 APPROVED（TR-000217），FIX-FRZ-09 完成 |
| CP-000273 | 2026-12-03T10:32:41.218Z | manual |  | 合并 main 后重新登记 FIX-M-J5-F（TR-000215）；FIX-M-I6-E 通过（TR-000216），登记 XR-FIX-M-J5-F、XR-FIX-M-I6-E、FIX-M-I6-F |
| CP-000272 | 2026-12-03T10:07:14.049Z | manual |  | DSN-SEO、DSN-BLK3 设计稿通过（TR-000208、TR-000209）；C7-08 两级脚本预算；FIX-FRZ-09 通过（TR-000210..TR-000212），待 XR-FIX-FRZ-09 |
| CP-000271 | 2026-12-03T09:50:58.102Z | manual |  | XR-FIX-M-I6 评审完成：CHANGES_REQUESTED，FIX-M-I6 重开，登记 FIX-M-I6-E |
| CP-000270 | 2026-12-03T09:33:49.644Z | manual |  | 合并最新 main 后重新登记：FIX-M-J5-B（TR-000204）、FIX-M-J5-D（TR-000205）、FU-M-J4-BOOT（TR-000206）通过；FIX-M-J5-E 拆出另开 PR |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000227 | 2026-12-04T06:39:34.650Z | C1-BLK2 | launch-readiness-visual | pass | npx vitest run tests/m-j3-quality-gates.test.ts |
| TR-000226 | 2026-12-04T06:39:26.788Z | C1-BLK2 | renderer-typecheck | pass | npx tsc -p tsconfig.json --noEmit |
| TR-000225 | 2026-12-04T06:39:25.194Z | C1-BLK2 | renderer | pass | npx vitest run |
| TR-000224 | 2026-12-04T06:39:22.860Z | FIX-M-I6-DNS-B | typecheck | pass | pnpm --filter @platform/core --filter @platform/crm-inquiries run typecheck |
| TR-000223 | 2026-12-04T06:39:18.290Z | FIX-M-I6-DNS-B | crm-inquiries | pass | npx vitest run |
| TR-000222 | 2026-12-04T06:39:15.334Z | FIX-M-I6-DNS-B | core | pass | npx vitest run |
| TR-000221 | 2026-12-03T11:14:24.058Z | C3-PUCK-C | c3-puck-c | pass | sh -c "for f in locks-c3-puck-c-tests locks-c3-puck-c-hardening-tests locks-c3-puck-b-tests locks-c3-puck-b-facts-tests locks-c3-puck-tests locks-c3-puck-hardening-tests; do node tools/eng/collab.mjs verify-tests .eng/test-locks/$f.json \|\| exit 1; done && pnpm --filter @platform/admin exec vitest run && pnpm --filter @platform/admin run typecheck && pnpm --filter @platform/i18n exec vitest run" |
| TR-000220 | 2026-12-03T11:14:08.467Z | C3-PUCK-B | c3-puck-b | pass | sh -c "for f in locks-c3-puck-b-tests locks-c3-puck-b-facts-tests locks-c3-puck-tests locks-c3-puck-hardening-tests; do node tools/eng/collab.mjs verify-tests .eng/test-locks/$f.json \|\| exit 1; done && pnpm --filter @platform/admin exec vitest run && pnpm --filter @platform/admin run typecheck && pnpm --filter @platform/i18n exec vitest run" |
| TR-000219 | 2026-12-03T11:13:43.940Z | C3-PUCK | c3-puck | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-c3-puck-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-c3-puck-hardening-tests.json && pnpm --filter @platform/admin exec vitest run && pnpm --filter @platform/admin run typecheck && pnpm --filter @platform/i18n exec vitest run" |
| TR-000218 | 2026-12-03T10:58:20.948Z | XR-FIX-M-J3 | xr-fix-m-j3-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-M-J3-cross-review.md && for f in .eng/test-locks/locks-m-j3-tests.json .eng/test-locks/locks-fix-m-j3-tests.json .eng/test-locks/locks-fix-m-j3-remaining-tests.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| exit 1; done && pnpm --filter @platform/launch-readiness --filter @platform/guards exec vitest run" |
<!-- eng:auto:end -->
