# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 65 |
| 就绪 | 44 |
| 进行中 | 3 |
| 测试中 | 1 |
| 外部阻塞 | 15 |
| 已通过 | 25 |
| 已完成 | 84 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 122。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000291 | 2026-12-03T20:34:08.426Z | manual |  | ADM-ASSET 通过（TR-000227），登记 XR-ADM-ASSET |
| CP-000290 | 2026-12-03T20:24:10.009Z | manual |  | ADM-FACT passed（预审修复、回归 28 条、TR-000226）；ADM-ASSET 实现完成、验收 78 条全过，安全预审进行中 |
| CP-000289 | 2026-12-03T20:06:25.909Z | manual |  | ADM-PROD passed（预审修复、回归 11 条、证据 TR-000225）；ADM-FACT 实现中 |
| CP-000288 | 2026-12-03T19:58:21.349Z | manual |  | ADM-QUOTE passed（预审修复、回归测试、证据 TR-000224）；ADM-PROD 实现与页面完成，64 条锁定测试通过，待安全预审 |
| CP-000287 | 2026-12-03T19:40:05.765Z | manual | ADM-CRM | ADM-INQ、ADM-CRM passed（TR-000222/223，PR #73 不合并），登记 XR-ADM-INQ、XR-ADM-CRM；ADM-QUOTE 实现中 |
| CP-000286 | 2026-12-03T11:14:25.255Z | manual |  | C3-PUCK-C 通过（合并上游后重放） |
| CP-000285 | 2026-12-03T11:14:09.471Z | manual |  | C3-PUCK-B 通过（合并上游后重放） |
| CP-000284 | 2026-12-03T11:13:44.948Z | manual |  | C3-PUCK 通过（合并上游后重放） |
| CP-000275 | 2026-12-03T10:58:34.419Z | manual |  | XR-FIX-M-J3 评审完成：CHANGES_REQUESTED，FIX-M-J3 重开，登记 FIX-M-J3-B |
| CP-000274 | 2026-12-03T10:52:03.108Z | manual |  | XR-FIX-FRZ-09 APPROVED（TR-000217），FIX-FRZ-09 完成 |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000227 | 2026-12-03T20:33:51.379Z | ADM-ASSET | adm-asset | pass | pnpm -s exec vitest run tests/adm-asset-assets.test.ts tests/adm-asset-review.test.ts |
| TR-000226 | 2026-12-03T20:22:15.308Z | ADM-FACT | adm-fact | pass | pnpm -s exec vitest run tests/adm-fact-facts.test.ts tests/adm-fact-review.test.ts |
| TR-000225 | 2026-12-03T20:06:16.954Z | ADM-PROD | adm-prod | pass | pnpm -s exec vitest run tests/adm-prod-products.test.ts tests/adm-prod-review.test.ts |
| TR-000224 | 2026-12-03T19:57:38.497Z | ADM-QUOTE | adm-quote | pass | pnpm -s exec vitest run tests/adm-quote-quotes.test.ts tests/adm-quote-review.test.ts |
| TR-000223 | 2026-12-03T19:39:27.897Z | ADM-CRM | adm-crm | pass | pnpm -s exec vitest run tests/adm-crm-customers.test.ts tests/adm-crm-review.test.ts |
| TR-000222 | 2026-12-03T19:39:20.942Z | ADM-INQ | adm-inq | pass | pnpm -s exec vitest run tests/adm-inq-inquiries.test.ts tests/adm-inq-review.test.ts |
| TR-000221 | 2026-12-03T11:14:24.058Z | C3-PUCK-C | c3-puck-c | pass | sh -c "for f in locks-c3-puck-c-tests locks-c3-puck-c-hardening-tests locks-c3-puck-b-tests locks-c3-puck-b-facts-tests locks-c3-puck-tests locks-c3-puck-hardening-tests; do node tools/eng/collab.mjs verify-tests .eng/test-locks/$f.json \|\| exit 1; done && pnpm --filter @platform/admin exec vitest run && pnpm --filter @platform/admin run typecheck && pnpm --filter @platform/i18n exec vitest run" |
| TR-000220 | 2026-12-03T11:14:08.467Z | C3-PUCK-B | c3-puck-b | pass | sh -c "for f in locks-c3-puck-b-tests locks-c3-puck-b-facts-tests locks-c3-puck-tests locks-c3-puck-hardening-tests; do node tools/eng/collab.mjs verify-tests .eng/test-locks/$f.json \|\| exit 1; done && pnpm --filter @platform/admin exec vitest run && pnpm --filter @platform/admin run typecheck && pnpm --filter @platform/i18n exec vitest run" |
| TR-000219 | 2026-12-03T11:13:43.940Z | C3-PUCK | c3-puck | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-c3-puck-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-c3-puck-hardening-tests.json && pnpm --filter @platform/admin exec vitest run && pnpm --filter @platform/admin run typecheck && pnpm --filter @platform/i18n exec vitest run" |
| TR-000218 | 2026-12-03T10:58:20.948Z | XR-FIX-M-J3 | xr-fix-m-j3-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-M-J3-cross-review.md && for f in .eng/test-locks/locks-m-j3-tests.json .eng/test-locks/locks-fix-m-j3-tests.json .eng/test-locks/locks-fix-m-j3-remaining-tests.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| exit 1; done && pnpm --filter @platform/launch-readiness --filter @platform/guards exec vitest run" |
<!-- eng:auto:end -->
