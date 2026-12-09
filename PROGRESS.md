# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 65 |
| 就绪 | 27 |
| 进行中 | 2 |
| 外部阻塞 | 17 |
| 已通过 | 23 |
| 已完成 | 116 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 122。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000360 | 2026-12-09T18:24:54.293Z | manual |  | FIX-C3-PUCK 通过（F1-F4 修复 + 锁定测试 13/13），登记 XR-FIX-C3-PUCK |
| CP-000359 | 2026-12-09T18:24:08.580Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000358 | 2026-12-09T18:23:26.021Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000357 | 2026-12-09T18:23:05.783Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000356 | 2026-12-09T18:21:56.638Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000355 | 2026-12-09T18:19:48.370Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000354 | 2026-12-09T17:46:38.168Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000353 | 2026-12-09T17:33:48.487Z | manual |  | XR-FU-SITESPEC-PATCH-SIZE 交叉评审通过（APPROVED），推进 FU-SITESPEC-PATCH-SIZE completed |
| CP-000352 | 2026-12-09T17:20:19.281Z | manual |  | XR-FU-EDITOR-PREVIEW-KEY 交叉评审通过（APPROVED），推进 FU-EDITOR-PREVIEW-KEY completed |
| CP-000351 | 2026-12-09T17:06:13.350Z | manual |  | XR-FU-FRZ-06-SEEDS 交叉评审通过（APPROVED），推进 FU-FRZ-06-SEEDS completed |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000261 | 2026-12-09T18:24:53.822Z | FIX-C3-PUCK | unit+typecheck+lint | pass |  |
| TR-000260 | 2026-12-09T17:33:48.100Z | XR-FU-SITESPEC-PATCH-SIZE | cross-review | pass |  |
| TR-000259 | 2026-12-09T17:20:18.900Z | XR-FU-EDITOR-PREVIEW-KEY | cross-review | pass |  |
| TR-000258 | 2026-12-09T17:06:12.990Z | XR-FU-FRZ-06-SEEDS | cross-review | pass |  |
| TR-000257 | 2026-12-09T15:56:03.780Z | XR-FIX-FRZ-06-B | cross-review | pass |  |
| TR-000256 | 2026-12-09T15:27:17.152Z | XR-C3-PUCK-C | cross-review | pass |  |
| TR-000255 | 2026-12-09T15:15:04.162Z | XR-C3-PUCK-B | cross-review | pass |  |
| TR-000254 | 2026-12-09T15:00:59.839Z | XR-C3-PUCK | cross-review | pass |  |
| TR-000253 | 2026-12-09T14:33:42.902Z | FIX-ENG-16 | FIX-ENG-16 独立锁定部署安全验收测试（10/10）、check-workflows 与 gate:secrets | pass | node --test tools/accept/tests/fix-eng16-deploy-hardening.test.mjs && node tools/accept/check-workflows.mjs && pnpm gate:secrets && pnpm lint |
| TR-000252 | 2026-12-09T14:06:40.784Z | FIX-ENG-19 | FIX-ENG-19 独立锁定测试（14/14）、ENG-19 既有锁定测试（87/87）、test:gates（119/119）与全仓 verify:locked-tests（243/257） | pass | node --test tools/eng/tests/fix-eng19-hardening.test.mjs && node --test tools/eng/tests/eng19-claimed-pr.test.mjs && node --test tools/accept/tests/*.test.mjs && node tools/accept/verify-locked-tests.mjs --skip-tools-node |
<!-- eng:auto:end -->
