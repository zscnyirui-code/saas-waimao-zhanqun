# 开发进度

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的内容写在自动区之外。

<!-- eng:auto:start -->
## 当前进度（自动生成）

| 状态 | 任务数 |
|---|---|
| 等待依赖 | 76 |
| 进行中 | 4 |
| 外部阻塞 | 1 |
| 已通过 | 3 |
| 已完成 | 5 |

需求覆盖：本轮 596 个功能点，已验证 9，已验收 0，覆盖率 1.5%。已实现待验证 0。

### 最近的检查点

| 编号 | 时间 | 触发 | 任务 | 说明 |
|---|---|---|---|---|
| CP-000033 | 2026-11-27T20:13:22.482Z | manual | ENG-09 | ENG-09 八份工程文档校准完成（TR-000055/57），M-J1 本机规范校验通过（TR-000056，待远端CI） |
| CP-000032 | 2026-11-27T20:06:58.505Z | manual |  | 登记所有者确认 FRZ-04 41 条裁定全部按默认值并更新交接 |
| CP-000031 | 2026-11-27T20:03:33.120Z | manual | M-J2 | M-J2 多模型协作规程完成（TR-000053/54）、FRZ-03/04 审计与 41 条待定清单落盘、本地分批提交与三 AI 自动交接就绪 |
| CP-000030 | 2026-11-27T10:23:42.533Z | session_end |  | 会话结束自动保存 |
| CP-000029 | 2026-11-26T08:05:50.678Z | turn_end |  | 回合结束自动保存 |
| CP-000028 | 2026-11-26T04:45:12.204Z | turn_end |  | 回合结束自动保存 |
| CP-000027 | 2026-11-26T03:57:21.798Z | pre_compact |  | 上下文压缩前自动保存 |
| CP-000026 | 2026-11-26T03:03:32.899Z | turn_end |  | 回合结束自动保存 |
| CP-000025 | 2026-11-26T01:12:36.335Z | pre_compact |  | 上下文压缩前自动保存 |
| CP-000024 | 2026-11-26T00:36:52.009Z | manual |  | 数据层第四轮：身份核对改为成员关系闭包（MEMBER/USAGE/SET）并拒绝复制权限与任何对象所有权；残留检查比对全部会话级来源的设置、预备语句、临时函数；提交与状态检查分两次往返；事务控制识别加固；APP_PROFILE 必须显式 local；非 ASCII 美元引号；两种引擎 135 项、真实 PG18 95 项通过（TR-000041…43） |

### 最近的测试记录

| 编号 | 时间 | 任务 | 套件 | 结果 | 命令 |
|---|---|---|---|---|---|
| TR-000063 | 2026-11-27T21:21:31.399Z | PKG-03 | agy-dual-pool-relay | pass | /Users/shao/.nvm/versions/node/v24.16.0/bin/node --test tools/eng/tests/agy-relay.test.mjs |
| TR-000062 | 2026-11-27T21:21:31.112Z | PKG-03 | adapters | pass | ./packages/adapters/node_modules/.bin/vitest run --root packages/adapters |
| TR-000061 | 2026-11-27T21:21:30.649Z | PKG-02 | workflows | pass | ./packages/workflows/node_modules/.bin/vitest run --root packages/workflows |
| TR-000060 | 2026-11-27T21:21:30.177Z | PKG-02 | ai-gateway | pass | ./packages/ai-gateway/node_modules/.bin/vitest run --root packages/ai-gateway |
| TR-000059 | 2026-11-27T21:21:29.740Z | PKG-01 | guards | pass | ./packages/guards/node_modules/.bin/vitest run --root packages/guards |
| TR-000058 | 2026-11-27T21:21:29.203Z | PKG-01 | industry-packs | pass | ./packages/industry-packs/node_modules/.bin/vitest run --root packages/industry-packs |
| TR-000057 | 2026-11-27T20:13:00.315Z | ENG-09 | accept:after-eng09 | pass | env -u PLATFORM_DB_ONLY_RANGE TEST_DB=pglite node tools/accept/run.mjs |
| TR-000056 | 2026-11-27T20:09:58.292Z | M-J1 | mj1:repo-conventions | pass | /Users/shao/.nvm/versions/node/v24.16.0/bin/node --test tools/eng/tests/m-j1-repo-spec.test.mjs |
| TR-000055 | 2026-11-27T20:09:36.675Z | ENG-09 | eng09:docs-consistency | pass | /Users/shao/.nvm/versions/node/v24.16.0/bin/node --test tools/eng/tests/eng-09-docs.test.mjs |
| TR-000054 | 2026-11-27T20:02:13.276Z | M-J2 | accept:after-m-j2 | pass | env -u PLATFORM_DB_ONLY_RANGE TEST_DB=pglite node tools/accept/run.mjs |
<!-- eng:auto:end -->
