# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 65 |
| 就绪 | 30 |
| 进行中 | 2 |
| 外部阻塞 | 17 |
| 已通过 | 15 |
| 已完成 | 136 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 122。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000380 | 2026-12-09T23:13:07.682Z | manual | FU-M-J5-B-TAIL | 完成 FU-M-J5-B-TAIL（L1-L7 全部余项），锁定测试 16/16 + @platform/oss-governance 181/181 + pnpm accept 83/83 全绿（仅在进程内 PGlite 验证，未在真实 PostgreSQL 验证），登记 XR-FU-M-J5-B-TAIL |
| CP-000379 | 2026-12-09T23:03:55.632Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000378 | 2026-12-09T23:03:07.258Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000377 | 2026-12-09T22:58:55.959Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000376 | 2026-12-09T22:56:48.062Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000375 | 2026-12-09T22:30:17.512Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000374 | 2026-12-09T22:16:52.138Z | manual |  | XR-ADM-UI 交叉评审通过（APPROVED），推进 ADM-UI completed |
| CP-000373 | 2026-12-09T22:01:57.444Z | manual |  | XR-FU-ENG-17-DOCS 交叉评审通过（APPROVED），推进 FU-ENG-17-DOCS completed |
| CP-000372 | 2026-12-09T21:45:22.235Z | manual |  | XR-FU-FRZ-09-A 交叉评审通过（APPROVED），推进 FU-FRZ-09-A completed |
| CP-000371 | 2026-12-09T21:30:09.499Z | manual |  | XR-FIX-M-I6-F 交叉评审通过（APPROVED），推进 FIX-M-I6-F completed |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000273 | 2026-12-12T14:20:25.190Z | ENG-21 | eng-policy | pass | node --test tools/eng/tests/eng-policy-self-label.test.mjs tools/eng/tests/eng19-claimed-pr.test.mjs tools/eng/tests/fix-eng19-hardening.test.mjs tools/eng/tests/claims-git-v2*.test.mjs |
| TR-000272 | 2026-12-09T23:12:52.947Z | FU-M-J5-B-TAIL | oss-governance/fu-m-j5-b-tail | pass |  |
| TR-000271 | 2026-12-09T22:16:51.755Z | XR-ADM-UI | cross-review | pass |  |
| TR-000270 | 2026-12-09T22:01:56.759Z | XR-FU-ENG-17-DOCS | cross-review | pass |  |
| TR-000269 | 2026-12-09T21:45:21.839Z | XR-FU-FRZ-09-A | cross-review | pass |  |
| TR-000268 | 2026-12-09T21:30:09.097Z | XR-FIX-M-I6-F | cross-review | pass |  |
| TR-000267 | 2026-12-09T20:38:03.518Z | XR-FIX-M-I6-CI-B | cross-review | pass |  |
| TR-000266 | 2026-12-09T20:24:35.060Z | XR-FIX-ENG-18 | cross-review | pass |  |
| TR-000265 | 2026-12-09T20:08:00.558Z | XR-FIX-FRZ-06-AMT-B | cross-review | pass |  |
| TR-000264 | 2026-12-09T19:44:16.518Z | XR-FIX-M-J4-BOOT-B | cross-review | pass |  |
<!-- eng:auto:end -->
