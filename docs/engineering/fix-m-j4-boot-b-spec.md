# FIX-M-J4-BOOT-B 规格：三个应用启动守卫统一与失败退出

来源：`docs/engineering/reviews/FU-M-J4-BOOT-cross-review.md` 中-1、低-1、低-2、低-3。改 `packages/migration-auditor/src/env-and-release.ts`、`apps/{admin,www,ops}/src/server/boot-guard.ts`、`apps/{admin,www,ops}/src/instrumentation.ts`、`docs/engineering/ENV-AND-RELEASE-GUIDE.md`。不改已有锁定测试；与已有锁定测试冲突处以已有锁定测试为准，实现方在备注里写明。

1. **共用的生产档位检查（中-1）**：`@platform/migration-auditor/env-and-release` 导出 `productionProfileProblem(env: { NODE_ENV?: string; APP_PROFILE?: string }): string | null`，语义与 `apps/admin/src/server/profile.ts` 现有同名函数一致（NODE_ENV 严格等于 `production` 且 APP_PROFILE 未设或 trim 后为空时返回问题描述，否则 null）。admin 的 `profile.ts` 改为转导出这个共用实现（保持现有导出名与行为，admin 已有锁定测试继续通过）。
2. **三个应用的启动钩子统一**：每个应用的 `boot-guard.ts` 导出 `runBootGuard(input: { nodeEnv: string | undefined; env: Readonly<Record<string, string | undefined>>; runtime: string | undefined; exit: (code: number) => void; log: (msg: string) => void }): Promise<void> | void`：
   - 先做第 1 条检查（任何运行时都做），再在 Node 运行时（`runtime` 为 undefined 或 `nodejs`）调用 `assertAppBootEnvironment(env)`；Edge 运行时跳过第二步。
   - 任一步失败：在 Node 运行时调用 `log`（带应用名前缀与原因，不含环境变量值）后调用 `exit(1)`，并仍抛出错误；非 Node 运行时只抛错。
   - `instrumentation.ts` 的 `register()` 只负责调用 `runBootGuard`，`nodeEnv` 必须写成字面量 `process.env.NODE_ENV`（生产构建时被替换为 "production"），`exit` 传 `process.exit`，`log` 传 `console.error`。
3. **ADAPTER_MODE 口径（低-2）**：`assertBootEnvironmentFromConfig` 对 `ADAPTER_MODE` 先 trim 再判（与 APP_PROFILE 一致）；trim 后为空按未设处理。
4. **篡改配置的错误码（低-3）**：`assertBootEnvironmentFromConfig` 内环境矩阵形状校验失败时抛 `AppError('precondition_failed')`（`validateMatrixShape` 自身的 `invalid_input` 在其他调用方不变，只在启动守卫这条路径上转换）。
5. **指南（低-1）**：`docs/engineering/ENV-AND-RELEASE-GUIDE.md` 补一段：守卫失败时进程以退出码 1 结束；部署健康检查须以 `/api/health` 的 HTTP 结果判定，不能只看进程或静态资源。

测试（非实现方编写并锁定 `.eng/test-locks/locks-fix-m-j4-boot-b-tests.json`）：`packages/migration-auditor/tests/fix-m-j4-boot-b.test.ts`（第 1、3、4 条）与 `apps/{admin,www,ops}/tests/fix-m-j4-boot-b.test.ts`（第 2 条：NODE_ENV=production 漏设或空设 APP_PROFILE 时 exit(1) 被调用且抛错、log 不含环境变量值；production+live 通过且不调用 exit；Edge 运行时跳过矩阵检查但仍做第 1 条；local 通过）。改 `process.env` 的用例结束时恢复。
