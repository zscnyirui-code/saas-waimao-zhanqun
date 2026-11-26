# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 76 |
| 就绪 | 3 |
| 进行中 | 4 |
| 已完成 | 3 |

需求覆盖：本轮 596 个功能点，已验证 0，已验收 0，覆盖率 0.0%。已实现待验证 0。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000022 | 2026-11-26T00:27:01.545Z | manual |  | FRZ-05 通过：共享内核与站点结构定稿（core 1123、sitespec 1481、i18n 7 项；31+3 条规格裁定）。正式提交检查点放在 FRZ-04 集成之后（工作区里还有建表 Agent 写到一半的迁移） |
| CP-000021 | 2026-11-26T00:13:51.803Z | turn_end |  | 回合结束自动保存 |
| CP-000020 | 2026-11-25T23:44:51.230Z | turn_end |  | 回合结束自动保存 |
| CP-000019 | 2026-11-25T23:44:17.102Z | manual |  | 数据层第三轮修复：连接错误监听、扩展残留检查（临时表/游标/LISTEN/咨询锁/会话设置基线）、事务内 search_path 把 pg_temp 放最后、拦截回调里的事务语句、数组解析、递归核对可切换角色、迁移器美元引号、线上禁 app_login 登录；两种引擎 109 项、真实 PG18 76 项通过（TR-000031…33）；FRZ-05 审查修复与 R-032；指南接入审查修复（.mwgrc 开关、包装脚本固定 cwd/限路径/关 fsmonitor/清日志变量、技能说明）；eng 275 项通过（TR-000034）；B-012/B-013 登记 |
| CP-000018 | 2026-11-25T23:17:12.070Z | manual |  | 统一验收 pnpm accept（tools/accept/run.mjs，15/15 必过项通过，跳过正被改动的 db/eng 测试）；可复用 Workflow：module-pipeline、independent-review 与脚本检查 check-workflows；ENG-06 备份恢复演练通过（TR-000030）；后台外壳按现代 Web 指南改进；文档同步（ARCHITECTURE、TESTING、ACCEPTANCE、SECURITY、HANDOVER 人工区） |
| CP-000017 | 2026-11-25T23:09:03.998Z | pre_compact |  | 上下文压缩前自动保存 |
| CP-000016 | 2026-11-25T23:07:14.329Z | pre_compact |  | 上下文压缩前自动保存 |
| CP-000015 | 2026-11-25T23:05:46.002Z | manual |  | core 11 处、sitespec 8 处缺陷修复（两包 2295 项通过，证据 TR-000021…29）；31 条规格裁定写入 docs/spec/rulings.md；引入 modern-web-guidance（锁定 1.0.0、离线、关遥测，ADR-0007、项目技能）；libvips 许可豁免；后台骨架浏览器验证通过（run-app.mjs）；子代理改用 claude-opus-5-5 |
| CP-000014 | 2026-11-25T22:42:07.362Z | recover |  | 恢复前保全未提交改动 |
| CP-000013 | 2026-11-25T22:29:40.108Z | pre_compact |  | 上下文压缩前自动保存 |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000040 | 2026-11-26T00:26:35.907Z | FRZ-05 | i18n:tsc-final | pass | ./node_modules/.bin/tsc -p tsconfig.json --noEmit |
| TR-000039 | 2026-11-26T00:26:34.900Z | FRZ-05 | i18n:vitest-final | pass | ./node_modules/.bin/vitest run |
| TR-000038 | 2026-11-26T00:26:32.761Z | FRZ-05 | sitespec:tsc-final | pass | ./node_modules/.bin/tsc -p tsconfig.json --noEmit |
| TR-000037 | 2026-11-26T00:26:31.246Z | FRZ-05 | sitespec:vitest-final | pass | ./node_modules/.bin/vitest run |
| TR-000036 | 2026-11-26T00:26:27.139Z | FRZ-05 | core:tsc-final | pass | ./node_modules/.bin/tsc -p tsconfig.json --noEmit |
| TR-000035 | 2026-11-26T00:26:25.295Z | FRZ-05 | core:vitest-final | pass | ./node_modules/.bin/vitest run |
| TR-000034 | 2026-11-25T23:42:15.126Z | ENG-01 | eng:all-275 | pass | node --test tools/eng/tests/agents-concurrency.test.mjs tools/eng/tests/checkpoint-backup.test.mjs tools/eng/tests/evidence-reqs.test.mjs tools/eng/tests/recovery-acceptance.test.mjs tools/eng/tests/render-audit-misc.test.mjs tools/eng/tests/tasks.test.mjs |
| TR-000033 | 2026-11-25T23:39:33.498Z | FRZ-03 | db:real-pg18 | pass | node tools/dev/with-db-env.mjs --real -- pnpm --filter @platform/db run test |
| TR-000032 | 2026-11-25T23:39:29.009Z | FRZ-03 | db:tsc | pass | ./node_modules/.bin/tsc -p tsconfig.json --noEmit |
| TR-000031 | 2026-11-25T23:39:28.421Z | FRZ-03 | db:pglite+bridge | pass | ./node_modules/.bin/vitest run |
<!-- eng:auto:end -->
