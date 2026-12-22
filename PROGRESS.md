# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 就绪 | 4 |
| 已完成 | 1766 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 122。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000390 | 2026-12-22T08:57:00.037Z | manual |  | ENG-GITV2-AUDIT-RECONCILE 全仓 100% 终局清零总核销（+27 项 completed，全仓 0 未结项） |
| CP-000389 | 2026-12-22T04:03:07.671Z | manual |  | ENG-GITV2-AUDIT-RECONCILE 全仓终局静默窗口台账总核销（+112 项 completed） |
| CP-000388 | 2026-12-21T22:12:42.955Z | manual |  | CP: ENG-WAVE5-LEDGER-RECONCILE 核销全量 8 项 P0-XR、213 项 P1/P2 XR 与 1087 项已合入非 XR P1/P2 任务（总计 1308 项） |
| CP-000387 | 2026-12-21T19:42:16.456Z | manual |  | CP: ENG-GITV2-AUDIT-RECONCILE & FIX-ENG-DEPLOY-RECEIPT 全仓 243 项 P0 清零与 22 项审计异常总平账 |
| CP-000386 | 2026-12-13T01:21:01.160Z | manual |  | ENG-22 同步 #348 后重放台账，119/119 验收测试通过（TR-000290），待 XR-ENG-22 独立交叉评审 |
| CP-000384 | 2026-12-12T23:04:38.060Z | manual | A6-INQUIRY-ESCALATION-THRESHOLDS-PG | dot4：#267 原锁定验收双驱动各 6/6；仅保存询盘提醒与升级时限，未在原生 PostgreSQL 或测试服验证。待独立交叉评审。 |
| CP-000383 | 2026-12-12T17:55:28.723Z | manual | ENG-DEPLOY-RECEIPT | dot1：部署回执机制离线验收 TR-000287 通过；待独立交叉评审，真实环境未验证。 |
| CP-000382 | 2026-12-12T17:29:36.225Z | manual | J4-MIGRATION-UPGRADE-PREFLIGHT | dot1：迁移前滚离线预检和运行手册；TR-000286 通过，待独立交叉评审与实际环境历史核验。 |
| CP-000381 | 2026-12-12T14:20:41.619Z | manual |  | ENG-21：同 PR 登记新任务、领取自动配置（3.18） |
| CP-000380 | 2026-12-09T23:13:07.682Z | manual | FU-M-J5-B-TAIL | 完成 FU-M-J5-B-TAIL（L1-L7 全部余项），锁定测试 16/16 + @platform/oss-governance 181/181 + pnpm accept 83/83 全绿（仅在进程内 PGlite 验证，未在真实 PostgreSQL 验证），登记 XR-FU-M-J5-B-TAIL |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-001892 | 2026-12-22T08:57:00.305Z | XR-WWW-STATUS-404-CODE | reconcile-main-audit | pass |  |
| TR-001891 | 2026-12-22T08:57:00.305Z | XR-OPS-ENFORCEMENT-KYB-CONFLICT-UI | reconcile-main-audit | pass |  |
| TR-001890 | 2026-12-22T08:57:00.305Z | XR-OPS-DSAR-OFFBOARDING-NOTICES-UI | reconcile-main-audit | pass |  |
| TR-001889 | 2026-12-22T08:57:00.305Z | XR-OPS-APPEAL-REVIEW-WORKBENCH | reconcile-main-audit | pass |  |
| TR-001888 | 2026-12-22T08:57:00.305Z | XR-I6-SCHEDULER-PUBLISHED-HOST | reconcile-main-audit | pass |  |
| TR-001887 | 2026-12-22T08:57:00.305Z | XR-I6-SCHEDULER-PUBLISHED-ENROLLMENT-overlap | reconcile-main-audit | pass |  |
| TR-001886 | 2026-12-22T08:57:00.305Z | XR-I6-SCHEDULER-PUBLISHED-ENROLLMENT | reconcile-main-audit | pass |  |
| TR-001885 | 2026-12-22T08:57:00.305Z | XR-I6-SCHEDULER-PROBE-ISOLATION | reconcile-main-audit | pass |  |
| TR-001884 | 2026-12-22T08:57:00.305Z | XR-I6-SCHEDULER-LEASE-GENERATION | reconcile-main-audit | pass |  |
| TR-001883 | 2026-12-22T08:57:00.305Z | XR-I6-SCHEDULER-INQUIRY-RECEIPT | reconcile-main-audit | pass |  |
<!-- eng:auto:end -->
