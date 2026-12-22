# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 就绪 | 4 |
| 已完成 | 1788 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 122。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000394 | 2026-12-22T13:21:39.366Z | manual |  | ENG-GITV2-AUDIT-RECONCILE 全仓 100% 终局清零总核销（+6 项 completed，全仓 0 未结项） |
| CP-000393 | 2026-12-22T11:54:03.405Z | manual |  | ENG-GITV2-AUDIT-RECONCILE 全仓 100% 终局清零总核销（+4 项 completed，全仓 0 未结项） |
| CP-000392 | 2026-12-22T11:14:24.267Z | manual |  | ENG-GITV2-AUDIT-RECONCILE 全仓 100% 终局清零总核销（+6 项 completed，全仓 0 未结项） |
| CP-000391 | 2026-12-22T09:51:14.953Z | manual |  | ENG-GITV2-AUDIT-RECONCILE 全仓 100% 终局清零总核销（+6 项 completed，全仓 0 未结项） |
| CP-000390 | 2026-12-22T08:57:00.037Z | manual |  | ENG-GITV2-AUDIT-RECONCILE 全仓 100% 终局清零总核销（+27 项 completed，全仓 0 未结项） |
| CP-000389 | 2026-12-22T04:03:07.671Z | manual |  | ENG-GITV2-AUDIT-RECONCILE 全仓终局静默窗口台账总核销（+112 项 completed） |
| CP-000388 | 2026-12-21T22:12:42.955Z | manual |  | CP: ENG-WAVE5-LEDGER-RECONCILE 核销全量 8 项 P0-XR、213 项 P1/P2 XR 与 1087 项已合入非 XR P1/P2 任务（总计 1308 项） |
| CP-000387 | 2026-12-21T19:42:16.456Z | manual |  | CP: ENG-GITV2-AUDIT-RECONCILE & FIX-ENG-DEPLOY-RECEIPT 全仓 243 项 P0 清零与 22 项审计异常总平账 |
| CP-000386 | 2026-12-13T01:21:01.160Z | manual |  | ENG-22 同步 #348 后重放台账，119/119 验收测试通过（TR-000290），待 XR-ENG-22 独立交叉评审 |
| CP-000384 | 2026-12-12T23:04:38.060Z | manual | A6-INQUIRY-ESCALATION-THRESHOLDS-PG | dot4：#267 原锁定验收双驱动各 6/6；仅保存询盘提醒与升级时限，未在原生 PostgreSQL 或测试服验证。待独立交叉评审。 |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-001914 | 2026-12-22T13:21:39.532Z | XR-J4-DUAL-WRITE-PHASE-GUARD | reconcile-main-audit | pass |  |
| TR-001913 | 2026-12-22T13:21:39.532Z | XR-J4-CHANGE-RESTORE-PROOF | reconcile-main-audit | pass |  |
| TR-001912 | 2026-12-22T13:21:39.532Z | XR-CT-WORKBENCH-SHELL | reconcile-main-audit | pass |  |
| TR-001911 | 2026-12-22T13:21:39.532Z | XR-ADM-NOTIFY-PREFS-EDIT-UI | reconcile-main-audit | pass |  |
| TR-001910 | 2026-12-22T13:21:39.532Z | XR-ADM-MOBILE-BOTTOM-SHEETS | reconcile-main-audit | pass |  |
| TR-001909 | 2026-12-22T13:21:39.532Z | XR-ADM-AUTOMATION-KILL-SWITCH-UI | reconcile-main-audit | pass |  |
| TR-001908 | 2026-12-22T11:54:03.646Z | XR-WWW-STATUS-INCIDENTS | reconcile-main-audit | pass |  |
| TR-001907 | 2026-12-22T11:54:03.646Z | XR-WWW-MARKETING-SIGNUP-PLANS-UI | reconcile-main-audit | pass |  |
| TR-001906 | 2026-12-22T11:54:03.646Z | XR-RENDERER-BUYER-RTL-THEME-QA | reconcile-main-audit | pass |  |
| TR-001905 | 2026-12-22T11:54:03.646Z | XR-ADM-EDITOR-UNSAVED-LEAVE-GUARD | reconcile-main-audit | pass |  |
<!-- eng:auto:end -->
