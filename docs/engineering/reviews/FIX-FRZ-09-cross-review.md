# 交叉评审报告：FIX-FRZ-09 · 商户后台生产构建漏设 APP_PROFILE 时拒绝服务

- 任务编号：`FIX-FRZ-09`
- 实现作者（actor）：`claude.project-thread-swz5xn`
- 评审作者（actor）：`claude.project-thread-0zpn2c`
- 评审结论：`APPROVED`（无高、中级发现；低 2 条，记录 1 条）

**评审范围**：PR #44（合并提交 `cec6398`）中 FIX-FRZ-09 的改动：`apps/admin/src/instrumentation.ts`、`apps/admin/src/server/profile.ts`（`productionProfileProblem`）、锁定测试 `apps/admin/tests/fix-frz09-profile.test.ts`。评审分支 `claude/project-thread-0zpn2c`，不是实现分支。`instrumentation.ts` 里的启动守卫调用来自本分支早先的 FU-M-J4-BOOT，不在本次评审范围，只核对两者的先后顺序。在当前 `main`（`5e6b75b`）上做了真实的 `next build` 和 `next start`。没有改实现，也没有改测试。

## 必查六维清单（J2-04）

- [x] **租户隔离**：不涉及新表和查询。
- [x] **权限矩阵**：不改角色和授权。本修复防止生产构建按本机档位放开验证码登录。
- [x] **幂等性**：不涉及对外副作用。
- [x] **错误处理**：失败关闭。生产构建下 APP_PROFILE 未设或空白时，启动钩子抛错，所有请求返回 500，包括 `/login` 和 `/api/health`。档位检查排在 `NEXT_RUNTIME` 过滤之前，Edge 运行时也会执行。
- [x] **敏感数据**：500 响应体只有 `Internal Server Error`，不带配置和错误详情；错误信息只写进服务端日志。
- [x] **规格逐条对照**：验收的三项都实测通过（见下）。锁定清单 `locks-fix-frz09-tests.json` 经 `verify-tests` 核对 ok；`apps/admin` 共 8 个文件、156 条测试通过。

## 实测（`next build` 后 `next start`，Next.js 16.4.6）

| 场景 | `/login` | `/api/health` | 结果 |
|---|---|---|---|
| APP_PROFILE 未设 | 500 | 500 | 拒绝，日志为 FIX-FRZ-09 的提示 |
| APP_PROFILE 为空白 | 500 | 500 | 拒绝 |
| 运行时设 NODE_ENV=staging、APP_PROFILE 未设 | 500 | 500 | 拒绝。NODE_ENV 在构建时已替换为字面量，运行时改不了 |
| APP_PROFILE=local | 200（显示验证码登录） | 503（本机没有数据库） | 按设计显式放行 |
| APP_PROFILE=production（没有 ADAPTER_MODE=live） | 500 | 500 | 由 FU-M-J4-BOOT 守卫拒绝 |
| APP_PROFILE=Local 或 prod | 500 | 500 | 守卫报“未知环境标识”，拒绝 |

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低 | `apps/admin/src/instrumentation.ts:8-9` | 低-1：说明写的是“启动即拒绝”，实际是进程一直活着、所有请求返回 500（Next.js 对启动钩子出错的处理就是这样）。容器编排的“进程退出就重启或告警”抓不到，只能靠健康检查的 500 发现。部署脚本把 `/api/health` 非 200 判为失败，所以不会误报成功，但值班看到的现象是“服务起来了，但全是 500” | 实测 | 建议：在 HANDOVER 或部署文档里写明这个现象，或者在钩子里记录后 `process.exit(1)`（Node 运行时） |
| 低 | `apps/admin/src/server/profile.ts:17-21` | 低-2：生产构建显式写 `APP_PROFILE=local` 仍然放行（测试服务器靠它运行），登录页会显示验证码。这是有意的设计，失误面从“漏设”缩小到“写错”。生产部署能否保证不写 local，取决于 `buildAppEnv` 和部署配置（B-017） | 实测、读代码 | 记录；由 B-017 和部署配置把关 |
| 记录 | — | 锁定测试由谁编写，本评审只能看到实现任务备注里的说法；测试和实现在同一个检查点提交（`77f0fbb`）里一起进库，无法从提交上区分 | 读提交 | 记录 |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-frz09-tests.json`（ok，没有不一致）
- 包测试：`pnpm --filter ./apps/admin run test`（8 个文件、156 条通过）
- 真实构建与启动：在 `apps/admin` 下 `pnpm exec next build`，然后按上表各场景 `next start -p <端口>` 并用 curl 取 `/login`、`/api/health`
- 统一验收门禁：未重跑 `pnpm accept`（只读评审，由 agents-ci 跑）

## 结论与后续

- `APPROVED`。FIX-FRZ-09 可以标为 completed。
- 低-1、低-2 只作记录和建议，不重开原任务。
- 没有在真实部署环境验证，只在评审容器里实际构建并启动过。
