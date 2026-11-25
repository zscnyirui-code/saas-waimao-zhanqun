# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 76 |
| 就绪 | 3 |
| 进行中 | 5 |
| 已完成 | 2 |

需求覆盖：本轮 596 个功能点，已验证 0，已验收 0，覆盖率 0.0%。已实现待验证 0。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000018 | 2026-11-25T23:17:12.070Z | manual |  | 统一验收 pnpm accept（tools/accept/run.mjs，15/15 必过项通过，跳过正被改动的 db/eng 测试）；可复用 Workflow：module-pipeline、independent-review 与脚本检查 check-workflows；ENG-06 备份恢复演练通过（TR-000030）；后台外壳按现代 Web 指南改进；文档同步（ARCHITECTURE、TESTING、ACCEPTANCE、SECURITY、HANDOVER 人工区） |
| CP-000017 | 2026-11-25T23:09:03.998Z | pre_compact |  | 上下文压缩前自动保存 |
| CP-000016 | 2026-11-25T23:07:14.329Z | pre_compact |  | 上下文压缩前自动保存 |
| CP-000015 | 2026-11-25T23:05:46.002Z | manual |  | core 11 处、sitespec 8 处缺陷修复（两包 2295 项通过，证据 TR-000021…29）；31 条规格裁定写入 docs/spec/rulings.md；引入 modern-web-guidance（锁定 1.0.0、离线、关遥测，ADR-0007、项目技能）；libvips 许可豁免；后台骨架浏览器验证通过（run-app.mjs）；子代理改用 claude-opus-5-5 |
| CP-000014 | 2026-11-25T22:42:07.362Z | recover |  | 恢复前保全未提交改动 |
| CP-000013 | 2026-11-25T22:29:40.108Z | pre_compact |  | 上下文压缩前自动保存 |
| CP-000012 | 2026-11-25T20:10:48.150Z | manual |  | 全量建表 Workflow（wf_204de527-911）已在后台启动：九组、三条通道；脚本存了一份在 tools/workflows/frz04-schema.workflow.js。数据层复审、core 与 sitespec 的验收测试、工程状态其余测试套件仍在后台。新增文档：SECURITY、TESTING、DEPLOYMENT、ACCEPTANCE；服务栈崩溃演练有了自动化脚本与证据 TR-000020 |
| CP-000011 | 2026-11-25T19:59:26.223Z | manual |  | 质量门禁：许可闸门与密钥扫描（13 项测试）、规范检查清零；packages/sitespec 写完并自测；工程状态的全局写锁按规格改为看 at（独立测试查出），三套独立测试 168 项通过 |
| CP-000010 | 2026-11-25T19:45:06.023Z | manual | FRZ-03 | 数据层按独立审查的 21 条发现修复：事务句柄失效、提交与残留校验、测试身份对齐线上、每类进程一个登录角色、迁移器加固、口令发摘要；沙盒两种引擎 83 项与真实库 59 项通过，15 个变异全被抓到；新增 packages/core（权限矩阵、状态机、金额、事实、事件） |
| CP-000009 | 2026-11-25T18:58:58.872Z | manual |  | 文档修正：沙盒内可以直接提交 Git；检查点技能同步更新；压缩后恢复流程核对无差异 |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000034 | 2026-11-25T23:42:15.126Z | ENG-01 | eng:all-275 | pass | node --test tools/eng/tests/agents-concurrency.test.mjs tools/eng/tests/checkpoint-backup.test.mjs tools/eng/tests/evidence-reqs.test.mjs tools/eng/tests/recovery-acceptance.test.mjs tools/eng/tests/render-audit-misc.test.mjs tools/eng/tests/tasks.test.mjs |
| TR-000033 | 2026-11-25T23:39:33.498Z | FRZ-03 | db:real-pg18 | pass | node tools/dev/with-db-env.mjs --real -- pnpm --filter @platform/db run test |
| TR-000032 | 2026-11-25T23:39:29.009Z | FRZ-03 | db:tsc | pass | ./node_modules/.bin/tsc -p tsconfig.json --noEmit |
| TR-000031 | 2026-11-25T23:39:28.421Z | FRZ-03 | db:pglite+bridge | pass | ./node_modules/.bin/vitest run |
| TR-000030 | 2026-11-25T23:14:31.097Z | ENG-06 | backup-drill | pass | node tools/accept/drill-backup.mjs |
| TR-000029 | 2026-11-25T22:59:59.854Z | FRZ-05 | i18n:tsc | pass | ./node_modules/.bin/tsc -p tsconfig.json --noEmit |
| TR-000028 | 2026-11-25T22:59:59.287Z | FRZ-05 | sitespec:tsc | pass | ./node_modules/.bin/tsc -p tsconfig.json --noEmit |
| TR-000027 | 2026-11-25T22:59:58.542Z | FRZ-05 | core:tsc | pass | ./node_modules/.bin/tsc -p tsconfig.json --noEmit |
| TR-000026 | 2026-11-25T22:59:49.380Z | FRZ-05 | i18nsc | pass | ./node_modules/.bin/tsc -p tsconfig.json --noEmit |
| TR-000025 | 2026-11-25T22:59:48.831Z | FRZ-05 | i18n:vitest | pass | ./node_modules/.bin/vitest run |
<!-- eng:auto:end -->
