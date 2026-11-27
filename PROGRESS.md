# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 76 |
| 就绪 | 2 |
| 进行中 | 4 |
| 已完成 | 4 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 0。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000031 | 2026-11-27T20:03:33.120Z | manual | M-J2 | M-J2 多模型协作规程完成（TR-000053/54）、FRZ-03/04 审计与 41 条待定清单落盘、本地分批提交与三 AI 自动交接就绪 |
| CP-000030 | 2026-11-27T10:23:42.533Z | session_end |  | 会话结束自动保存 |
| CP-000029 | 2026-11-26T08:05:50.678Z | turn_end |  | 回合结束自动保存 |
| CP-000028 | 2026-11-26T04:45:12.204Z | turn_end |  | 回合结束自动保存 |
| CP-000027 | 2026-11-26T03:57:21.798Z | pre_compact |  | 上下文压缩前自动保存 |
| CP-000026 | 2026-11-26T03:03:32.899Z | turn_end |  | 回合结束自动保存 |
| CP-000025 | 2026-11-26T01:12:36.335Z | pre_compact |  | 上下文压缩前自动保存 |
| CP-000024 | 2026-11-26T00:36:52.009Z | manual |  | 数据层第四轮：身份核对改为成员关系闭包（MEMBER/USAGE/SET）并拒绝复制权限与任何对象所有权；残留检查比对全部会话级来源的设置、预备语句、临时函数；提交与状态检查分两次往返；事务控制识别加固；APP_PROFILE 必须显式 local；非 ASCII 美元引号；两种引擎 135 项、真实 PG18 95 项通过（TR-000041…43） |
| CP-000023 | 2026-11-26T00:27:27.280Z | turn_end |  | 回合结束自动保存 |
| CP-000022 | 2026-11-26T00:27:01.545Z | manual |  | FRZ-05 通过：共享内核与站点结构定稿（core 1123、sitespec 1481、i18n 7 项；31+3 条规格裁定）。正式提交检查点放在 FRZ-04 集成之后（工作区里还有建表 Agent 写到一半的迁移） |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000054 | 2026-11-27T20:02:13.276Z | M-J2 | accept:after-m-j2 | pass | env -u PLATFORM_DB_ONLY_RANGE TEST_DB=pglite node tools/accept/run.mjs |
| TR-000053 | 2026-11-27T19:58:13.873Z | M-J2 | j2:collab-spec | pass | /Users/shao/.nvm/versions/node/v24.16.0/bin/node --test tools/eng/tests/m-j2-collab.test.mjs |
| TR-000052 | 2026-11-27T19:57:29.447Z | M-J2 | j2:collab-spec | error | node --test tools/eng/tests/m-j2-collab.test.mjs |
| TR-000051 | 2026-11-27T18:45:33.606Z | ENG-08 | accept:admin-health-and-recovery | pass | node tools/accept/run.mjs |
| TR-000050 | 2026-11-27T18:42:18.852Z | ENG-06 | recovery:backup-restore | pass | node tools/accept/drill-backup.mjs |
| TR-000049 | 2026-11-27T18:42:16.043Z | ENG-04 | recovery:hooks | pass | node tools/accept/check-engineering.mjs hooks |
| TR-000048 | 2026-11-27T18:42:14.750Z | ENG-03 | recovery:skills | pass | node tools/accept/check-engineering.mjs skills |
| TR-000047 | 2026-11-27T18:41:47.342Z | FRZ-09 | admin:health-contract | pass | pnpm --filter @platform/admin run test |
| TR-000046 | 2026-11-27T18:37:49.195Z | ENG-09 | docs:links-after-acceptance-sync | pass | node tools/accept/check-links.mjs |
| TR-000045 | 2026-11-27T18:37:49.034Z | ENG-07 | workflows:syntax-after-continuation-guide | pass | node tools/accept/check-workflows.mjs |
<!-- eng:auto:end -->
