# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 61 |
| 就绪 | 16 |
| 外部阻塞 | 7 |
| 已通过 | 9 |
| 已完成 | 66 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 129。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000252 | 2026-12-03T04:44:38.795Z | manual |  | FIX-M-I6-B 通过：保留地址段、多语言文件与嗅探、脱敏误遮与截断残留、告警零宽全角、Webhook 仅 https 与拦截审计（无真实网络与对象存储验证） |
| CP-000251 | 2026-12-03T03:23:24.946Z | manual |  | FIX-M-I6 通过：脱敏、出站与上传安全判定接入真实路径（无真实网络与对象存储验证） |
| CP-000250 | 2026-12-03T02:08:51.693Z | manual |  | FIX-M-J5 通过：M-J5 租户编排按租户与动作核对、删除复核、逐步提交、墓碑与租约（PGlite，未在真库验证） |
| CP-000249 | 2026-12-03T01:07:50.575Z | manual |  | review(XR-M-I6): M-I6 交叉评审 CHANGES_REQUESTED，退回 M-I6，登记 FIX-M-I6 |
| CP-000248 | 2026-12-03T00:53:21.687Z | manual |  | review(XR-M-J5): M-J5 交叉评审 CHANGES_REQUESTED，退回 M-J5，登记 FIX-M-J5 |
| CP-000247 | 2026-12-03T00:38:38.591Z | manual |  | review(XR-M-J4): M-J4 交叉评审 CHANGES_REQUESTED，退回 M-J4，登记 FIX-M-J4 |
| CP-000246 | 2026-12-03T00:21:26.347Z | manual |  | review(XR-M-J3): M-J3 交叉评审 CHANGES_REQUESTED，退回 M-J3，登记 FIX-M-J3 |
| CP-000245 | 2026-12-03T00:04:45.979Z | manual |  | fix(FIX-FRZ-06): 修复 FRZ-06 交叉评审与安全复核发现，登记 XR-FIX-FRZ-06 |
| CP-000244 | 2026-12-02T23:25:59.131Z | manual |  | review(XR-FRZ-06): FRZ-06 交叉评审 CHANGES_REQUESTED，退回 FRZ-06，登记 FIX-FRZ-06 |
| CP-000243 | 2026-12-02T22:56:48.643Z | manual |  | feat(FRZ-09): 应用骨架——后台本机登录与空首页、官网与运营台骨架、买家站点与渲染器本机启动；健康检查改 app_auth 探库 |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000172 | 2026-12-03T04:43:56.707Z | FIX-M-I6-B | parser | pass | pnpm --filter @platform/parser run test |
| TR-000171 | 2026-12-03T04:43:54.966Z | FIX-M-I6-B | adapters | pass | pnpm --filter @platform/adapters run test |
| TR-000170 | 2026-12-03T04:43:52.772Z | FIX-M-I6-B | storage-and-media | pass | pnpm --filter @platform/storage-and-media run test |
| TR-000169 | 2026-12-03T04:43:50.736Z | FIX-M-I6-B | crm-inquiries | pass | pnpm --filter @platform/crm-inquiries run test |
| TR-000168 | 2026-12-03T04:43:48.467Z | FIX-M-I6-B | growth-ops | pass | pnpm --filter @platform/growth-ops run test |
| TR-000167 | 2026-12-03T04:43:42.858Z | FIX-M-I6-B | core | pass | pnpm --filter @platform/core run test |
| TR-000166 | 2026-12-03T03:18:03.494Z | FIX-M-I6 | parser | pass | pnpm --filter @platform/parser run test |
| TR-000165 | 2026-12-03T03:18:01.879Z | FIX-M-I6 | adapters | pass | pnpm --filter @platform/adapters run test |
| TR-000164 | 2026-12-03T03:18:00.112Z | FIX-M-I6 | crm-inquiries | pass | pnpm --filter @platform/crm-inquiries run test |
| TR-000163 | 2026-12-03T03:17:58.307Z | FIX-M-I6 | storage-and-media | pass | pnpm --filter @platform/storage-and-media run test |
<!-- eng:auto:end -->
