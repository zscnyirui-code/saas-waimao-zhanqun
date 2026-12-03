# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 63 |
| 就绪 | 35 |
| 进行中 | 2 |
| 外部阻塞 | 14 |
| 已通过 | 20 |
| 已完成 | 81 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 122。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000276 | 2026-12-03T10:54:53.069Z | manual |  | C3-PUCK-C 通过：整站样式、AI 一句话修改（沙盒）、中文界面 |
| CP-000275 | 2026-12-03T10:27:10.280Z | manual |  | C3-PUCK-B 通过（合并后重放） |
| CP-000274 | 2026-12-03T10:26:30.309Z | manual |  | C3-PUCK 通过（合并 main 后重放） |
| CP-000272 | 2026-12-03T10:07:14.049Z | manual |  | DSN-SEO、DSN-BLK3 设计稿通过（TR-000208、TR-000209）；C7-08 两级脚本预算；FIX-FRZ-09 通过（TR-000210..TR-000212），待 XR-FIX-FRZ-09 |
| CP-000271 | 2026-12-03T09:50:58.102Z | manual |  | XR-FIX-M-I6 评审完成：CHANGES_REQUESTED，FIX-M-I6 重开，登记 FIX-M-I6-E |
| CP-000270 | 2026-12-03T09:33:49.644Z | manual |  | 合并最新 main 后重新登记：FIX-M-J5-B（TR-000204）、FIX-M-J5-D（TR-000205）、FU-M-J4-BOOT（TR-000206）通过；FIX-M-J5-E 拆出另开 PR |
| CP-000269 | 2026-12-03T09:16:09.668Z | manual |  | FU-FRZ-09-A 通过：验证码表与会话表上限、CLI 拒符号链接；登记 XR-FU-FRZ-09-A |
| CP-000268 | 2026-12-03T09:15:51.224Z | manual |  | XR-ENG-16 要求修改（高2 中2）、XR-C1-VAR 通过；登记 FIX-ENG-16 |
| CP-000267 | 2026-12-03T09:15:33.878Z | manual |  | XR-ENG-19（高2 中2）、XR-ENG-18（中1）交叉评审均要求修改；登记 FIX-ENG-19、FIX-ENG-18、B-018 |
| CP-000266 | 2026-12-03T09:15:02.537Z | manual |  | XR-FIX-FRZ-06、XR-FIX-M-J5 要求修改，XR-FRZ-09 通过；登记 FIX-FRZ-06-B、FIX-M-J5-F、FU-FRZ-09-A、B-017（在最新 main 上重放） |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000216 | 2026-12-03T10:54:31.684Z | C3-PUCK-C | c3-puck-c | pass | sh -c "for f in locks-c3-puck-c-tests locks-c3-puck-c-hardening-tests locks-c3-puck-b-tests locks-c3-puck-b-facts-tests locks-c3-puck-tests locks-c3-puck-hardening-tests; do node tools/eng/collab.mjs verify-tests .eng/test-locks/$f.json \|\| exit 1; done && pnpm --filter @platform/admin exec vitest run && pnpm --filter @platform/admin run typecheck && pnpm --filter @platform/i18n exec vitest run" |
| TR-000215 | 2026-12-03T10:42:53.992Z | C3-PUCK-C | c3-puck-c | pass | sh -c "for f in locks-c3-puck-c-tests locks-c3-puck-b-tests locks-c3-puck-b-facts-tests locks-c3-puck-tests locks-c3-puck-hardening-tests; do node tools/eng/collab.mjs verify-tests .eng/test-locks/$f.json \|\| exit 1; done && pnpm --filter @platform/admin exec vitest run && pnpm --filter @platform/admin run typecheck && pnpm --filter @platform/i18n exec vitest run" |
| TR-000214 | 2026-12-03T10:27:01.104Z | C3-PUCK-B | c3-puck-b | pass | sh -c "for f in locks-c3-puck-b-tests locks-c3-puck-b-facts-tests locks-c3-puck-tests locks-c3-puck-hardening-tests; do node tools/eng/collab.mjs verify-tests .eng/test-locks/$f.json \|\| exit 1; done && pnpm --filter @platform/admin exec vitest run && pnpm --filter @platform/admin run typecheck && pnpm --filter @platform/i18n exec vitest run" |
| TR-000213 | 2026-12-03T10:26:21.115Z | C3-PUCK | c3-puck | pass | sh -c "node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-c3-puck-tests.json && node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-c3-puck-hardening-tests.json && pnpm --filter @platform/admin exec vitest run && pnpm --filter @platform/admin run typecheck && pnpm --filter @platform/i18n exec vitest run" |
| TR-000212 | 2026-12-03T10:07:12.930Z | FIX-FRZ-09 | next-start-smoke | pass |  |
| TR-000211 | 2026-12-03T10:07:12.807Z | FIX-FRZ-09 | admin-typecheck | pass | pnpm --filter @platform/admin run typecheck |
| TR-000210 | 2026-12-03T10:07:11.500Z | FIX-FRZ-09 | admin | pass | pnpm --filter @platform/admin exec vitest run |
| TR-000209 | 2026-12-03T10:07:04.043Z | DSN-BLK3 | figma-screenshot-review | pass |  |
| TR-000208 | 2026-12-03T10:07:03.872Z | DSN-SEO | figma-screenshot-review | pass |  |
| TR-000207 | 2026-12-03T09:50:33.867Z | XR-FIX-M-I6 | xr-fix-m-i6-review | pass | sh -c "node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-M-I6-cross-review.md && for f in .eng/test-locks/locks-fix-m-i6*.json; do node tools/eng/collab.mjs verify-tests $f >/dev/null \|\| exit 1; done && pnpm --filter @platform/growth-ops --filter @platform/core --filter @platform/crm-inquiries exec vitest run" |
<!-- eng:auto:end -->
