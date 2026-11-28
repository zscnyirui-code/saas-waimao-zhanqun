# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 75 |
| 就绪 | 1 |
| 已中断 | 3 |
| 外部阻塞 | 1 |
| 已完成 | 43 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 116。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000138 | 2026-11-28T15:52:26.863Z | manual |  | FRZ-08 收口：pnpm accept 改为执行各包自己的 test 脚本（独立测试 5/5、门禁自测 109/109、统一验收 78/78）；修正三个包 test 脚本的迁移编号段写法；B-001 核实解除，CLAUDE.md 第 5 节改为按任务分档；按所有者指示暂停新 PKG 批次并精简交接区段；ACCEPTANCE 去掉过期的手写进度数字 |
| CP-000137 | 2026-11-28T15:45:51.779Z | turn_end |  | 回合结束自动保存 |
| CP-000136 | 2026-11-28T15:38:36.967Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000135 | 2026-11-28T15:32:57.786Z | manual |  | 同步 PKG-34..37 结项状态视图与追踪矩阵 |
| CP-000134 | 2026-11-28T15:32:56.850Z | manual |  | 闭环交付 PKG-34..37（基线28张表100%真库SQL+RLS接通、2FA与税务发票、流式错峰网关、异步OCR、运营全景与5份Runbooks）并通过78/78步门禁 |
| CP-000133 | 2026-11-28T15:29:38.152Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000132 | 2026-11-28T15:26:21.220Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000131 | 2026-11-28T15:24:06.015Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000130 | 2026-11-28T15:23:51.525Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |
| CP-000129 | 2026-11-28T15:22:18.932Z | turn_end |  | Antigravity(google) 回合结束自动检查点 |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000104 | 2026-11-28T15:50:01.907Z | FRZ-08 | accept | pass | pnpm accept |
| TR-000103 | 2026-11-28T15:44:54.335Z | FRZ-08 | test:gates | pass | pnpm test:gates |
| TR-000102 | 2026-11-28T15:44:14.979Z | FRZ-08 | frz08-test-script-honored | pass | node --test tools/accept/tests/frz08-test-script-honored.test.mjs |
| TR-000101 | 2026-11-28T15:35:03.926Z | FRZ-08 | pkg-script:local-server | pass | pnpm --filter @platform/local-server run test |
| TR-000100 | 2026-11-28T15:35:02.819Z | FRZ-08 | pkg-script:launch-readiness | pass | pnpm --filter @platform/launch-readiness run test |
| TR-000099 | 2026-11-28T15:34:58.824Z | FRZ-08 | pkg-script:db-repositories | pass | pnpm --filter @platform/db-repositories run test |
| TR-000098 | 2026-11-28T15:27:59.513Z | PKG-34 | vitest | pass | pnpm --filter @platform/db-repositories run test |
| TR-000097 | 2026-11-28T15:25:25.599Z | PKG-35 | vitest | pass | pnpm --filter @platform/tenancy run test |
| TR-000096 | 2026-11-28T15:23:59.893Z | PKG-36 | vitest | pass | pnpm --filter @platform/ai-gateway --filter @platform/parser --filter @platform/site-engine run test |
| TR-000095 | 2026-11-28T15:22:00.865Z | PKG-37 | vitest | pass | pnpm --filter @platform/growth-ops run test |
<!-- eng:auto:end -->
