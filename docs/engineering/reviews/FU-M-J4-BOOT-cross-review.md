# 交叉评审报告：FU-M-J4-BOOT · 启动守卫接入商户后台、官网、运营台

- 任务编号：`FU-M-J4-BOOT`
- 实现作者（actor）：`claude.project-thread-0zpn2c`
- 评审作者（actor）：`claude.project-thread-du7ewm-l`
- 评审结论：`CHANGES_REQUESTED`（中 1 条：www、ops 生产构建漏设 APP_PROFILE 时按 local 放行；低 5 条；修复登记 FIX-M-J4-BOOT-B）

评审范围：实现提交 `6c952dc`（CP-000251），随 PR #31（合并提交 `041f26f`）合入；其后 `77f0fbb`（FIX-FRZ-09）给 `apps/admin/src/instrumentation.ts` 加了 `productionProfileProblem`，www、ops 未加。在 `main`（`880dbf7`）上复核。评审方是另一个 Claude 云端会话（分支 `claude/project-thread-du7ewm-l`，非实现分支），加一个独立的只读安全审查子代理，在仓库副本里实跑 `next build` + `next start`（Next 16.4.6）验证各环境组合。未改动任何实现与测试。未在真库、测试服务器或 Cloudflare 上验证。

## 必查六维清单（J2-04）

- [x] **租户隔离**：不适用，无新表、查询或数据库连接。守卫在任何路由处理之前执行（Next `base-server.js` 的 `prepare()`，`handleRequest` 先 `await this.prepare()`）。
- [x] **权限矩阵**：不适用。后台本机登录门槛 `apps/admin/src/server/profile.ts:5-8` 与守卫 `boot-guard.ts:7` 对档位的去空白与空值口径一致；production 下本机登录被拒（`apps/admin/src/server/auth.ts:57-62`）。
- [x] **幂等性**：不适用，无对外副作用。`register()` 失败结果被 Next 缓存，之后每个请求同样失败，不会重试放行。
- [ ] **错误处理**：动态请求失败关闭：production 缺 live、档位大小写错误、`ADAPTER_MODE="live "`、admin 的 staging+sandbox 与漏设档位，`/`、`/api/health`、Server Action、不存在路径均 500（实测）。缺口见中-1、低-1、低-2、低-3。
- [x] **敏感数据**：500 响应体为通用 `Internal Server Error`，错误只写 stderr，内容为档位名与规则说明，不含环境变量值或密钥（实测）。
- [ ] **规格逐条对照**：验收“生产入口按 APP_PROFILE 与 ADAPTER_MODE 调用守卫，production 不合格失败关闭，有测试”字面满足，但 production 漏设 APP_PROFILE 被当成 local 放行（中-1）。锁定清单指纹核验通过，测试文件只在 `6c952dc` 出现一次，实现未改锁定测试。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 中 | `apps/www/src/instrumentation.ts:3-8`、`apps/ops/src/instrumentation.ts:3-8`、`apps/www/src/server/boot-guard.ts:7`、`apps/ops/src/server/boot-guard.ts:7` | 中-1：生产构建（`next start`，NODE_ENV=production）漏设或空设 APP_PROFILE 时守卫按 local 放行，`/` 与 `/api/health` 返回 200。admin 已由 FIX-FRZ-09 的 `productionProfileProblem` 堵住，www、ops 没有，三份守卫开始各写各的 | 实测（www 不设与空设均 200；admin 同条件 500）；ops 与 www 代码逐字相同，读代码推断 | 登记 FIX-M-J4-BOOT-B：把“NODE_ENV=production 必须显式设 APP_PROFILE”放进共用守卫，三个应用统一，补锁定测试 |
| 低 | `apps/*/src/instrumentation.ts`；`docs/engineering/ENV-AND-RELEASE-GUIDE.md` | 低-1：守卫失败时进程不退出，日志先打 `✓ Ready`，`/_next/static/*` 仍 200；看进程存活、TCP 探活或静态资源的健康检查会误判。实现提交写进指南的说明在合并 PR #31 时丢失。现有 `infra/deploy/deploy.sh:62-75` 只认 `/api/health` 的 200/503，部署不会误报成功 | 实测 + 读代码 | 登记 FIX-M-J4-BOOT-B（Node 运行时失败后记日志并 `process.exit(1)`，补回指南说明） |
| 低 | `packages/migration-auditor/src/env-and-release.ts:285-289`；`apps/*/src/server/boot-guard.ts:7` | 低-2：APP_PROFILE 去首尾空白，ADAPTER_MODE 不去，口径不一致（结果仍失败关闭） | 实测 | 登记 FIX-M-J4-BOOT-B |
| 低 | `env-and-release.ts:241-263` | 低-3：环境配置被篡改时抛 `invalid_input`，与测试约定和注释的 `precondition_failed` 不一致（结果仍失败关闭；环境定义在构建时打进 chunk，运行时篡改无效） | 实测 | 登记 FIX-M-J4-BOOT-B |
| 低 | `.eng/evidence/TR-000206.log`；`.eng/state.json` | 低-4：main 上本任务唯一证据 TR-000206 日志 0 字节、`duration_ms` 0，引用的编号在 main 上属于别的任务；next build + start 实测无可复核证据。本评审已补跑测试全部通过 | 读状态与证据文件 | 本评审 test run 补证据 |
| 低 | `apps/storefront-worker/src/serve.ts`；`apps/*/src/instrumentation.ts:4-5` | 低-5：买家站点生产入口（Cloudflare Worker）尚不存在，将来加上时须接守卫（从 bindings 读环境）。Edge 跳过目前无缺口：三个应用无 middleware 与 edge 路由；standalone 同样执行钩子 | grep 实查 + 读代码推断 | 记录在案 |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fu-m-j4-boot-tests.json` → `ok:true`，3 个文件一致。
- `vitest run tests/fu-m-j4-boot.test.ts`：admin、www、ops 各 20/20；三个应用全量 156/156、33/33、33/33。
- 仓库副本 `next build`（www、admin）成功，`next start` 实测各环境组合，结果见上。复现与探测脚本、启动日志在会话草稿区，未入库。
- 统一验收门禁：`pnpm accept` 未跑。未在真库、测试服务器或 Cloudflare 上验证。
