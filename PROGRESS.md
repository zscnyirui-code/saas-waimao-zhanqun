# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 52 |
| 就绪 | 1289 |
| 外部阻塞 | 10 |
| 已通过 | 19 |
| 已完成 | 316 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 122。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000387 | 2026-12-21T19:42:16.456Z | manual |  | CP: ENG-GITV2-AUDIT-RECONCILE & FIX-ENG-DEPLOY-RECEIPT 全仓 243 项 P0 清零与 22 项审计异常总平账 |
| CP-000386 | 2026-12-13T01:21:01.160Z | manual |  | ENG-22 同步 #348 后重放台账，119/119 验收测试通过（TR-000290），待 XR-ENG-22 独立交叉评审 |
| CP-000384 | 2026-12-12T23:04:38.060Z | manual | A6-INQUIRY-ESCALATION-THRESHOLDS-PG | dot4：#267 原锁定验收双驱动各 6/6；仅保存询盘提醒与升级时限，未在原生 PostgreSQL 或测试服验证。待独立交叉评审。 |
| CP-000383 | 2026-12-12T17:55:28.723Z | manual | ENG-DEPLOY-RECEIPT | dot1：部署回执机制离线验收 TR-000287 通过；待独立交叉评审，真实环境未验证。 |
| CP-000382 | 2026-12-12T17:29:36.225Z | manual | J4-MIGRATION-UPGRADE-PREFLIGHT | dot1：迁移前滚离线预检和运行手册；TR-000286 通过，待独立交叉评审与实际环境历史核验。 |
| CP-000381 | 2026-12-12T14:20:41.619Z | manual |  | ENG-21：同 PR 登记新任务、领取自动配置（3.18） |
| CP-000380 | 2026-12-09T23:13:07.682Z | manual | FU-M-J5-B-TAIL | 完成 FU-M-J5-B-TAIL（L1-L7 全部余项），锁定测试 16/16 + @platform/oss-governance 181/181 + pnpm accept 83/83 全绿（仅在进程内 PGlite 验证，未在真实 PostgreSQL 验证），登记 XR-FU-M-J5-B-TAIL |
| CP-000379 | 2026-12-09T23:03:55.632Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000378 | 2026-12-09T23:03:07.258Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000377 | 2026-12-09T22:58:55.959Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000461 | 2026-12-21T19:42:16.554Z | ENG-GITV2-AUDIT-RECONCILE | reconcile-main-audit | pass |  |
| TR-000460 | 2026-12-21T19:42:16.554Z | CH-5 | reconcile-main-audit | pass |  |
| TR-000459 | 2026-12-21T19:42:16.554Z | CH-4 | reconcile-main-audit | pass |  |
| TR-000458 | 2026-12-21T19:42:16.554Z | CH-3 | reconcile-main-audit | pass |  |
| TR-000457 | 2026-12-21T19:42:16.554Z | CH-2 | reconcile-main-audit | pass |  |
| TR-000456 | 2026-12-21T19:42:16.554Z | CH-1 | reconcile-main-audit | pass |  |
| TR-000455 | 2026-12-21T19:42:16.554Z | M-I4 | reconcile-main-audit | pass |  |
| TR-000454 | 2026-12-21T19:42:16.554Z | M-I3 | reconcile-main-audit | pass |  |
| TR-000453 | 2026-12-21T19:42:16.554Z | M-H6 | reconcile-main-audit | pass |  |
| TR-000452 | 2026-12-21T19:42:16.554Z | M-H5 | reconcile-main-audit | pass |  |
<!-- eng:auto:end -->
