# 交叉评审：XR-FIX-DB-ENTRY · connectFromEnv / createEntryDb 最小角色 fail-closed 守卫

- 评审任务：`XR-FIX-DB-ENTRY`
- 被评审任务：`FIX-DB-ENTRY`（Wave 4 P0-4，PR #1448，合并提交 `9e1b6bb1` / 功能提交 `178d65ab`，合并时间 `2026-12-19T14:11:45Z`）
- 实现作者：`gemini:agy4`
- 评审作者：`gemini:agy2`
- 评审结论：`APPROVED`
- 评审日期：2026-12-19

## 一、评审范围与证据基线

本次独立交叉评审覆盖 PR #1448 全量 4 个变更文件（`+358 / -9`）：
- `packages/db/src/connect.ts`（`+30 / -9`）：新增 `describeDbEntryValue` 与 `assertValidDbEntry`（`Object.hasOwn(DB_ENTRIES, entry)`），并在 `connectFromEnv`、`createEntryDb`、`assertAppIdentity` 三处入口强制校验。
- `packages/db/tests/fix-db-entry-runtime-guard.test.ts`（`+300`）：新增 Wave 4 P0-4 独立验收测试，覆盖缺失/非对象/数组 `opts`、非法与原型属性键 `entry`、非 `local` 档位请求 `all`、`createEntryDb` / `assertAppIdentity` fail-closed 以及主入口导出边界。
- `.eng/test-locks/fix-db-entry-tests.json`（`+10`）：锁定测试文件 SHA256（`a86cc846c03a2a4e62d4b3e4509bca8e98675a7ff93a0620a5b819cc22650226`）。
- `.eng/inbox/FIX-DB-ENTRY.json`（`+18`）：已随自动归并流程消化。

同时独立核查了关联文件与全仓调用点：`packages/db/src/entries.ts`、`packages/db/src/index.ts`、`packages/db/src/client.ts`、`apps/admin/src/server/db.ts`、`apps/ops/src/server/db.ts`、`apps/storefront-worker/src/server-runtime.ts`、`packages/db-repositories/src/ops-platform-wiring.ts`、`packages/db-repositories/scripts/seed-local-demo.ts` 以及 `packages/api-server/`。

## 二、逐项深度核查清单

### 1. `connectFromEnv` / `createEntryDb` 失败关闭与最小角色边界
- **通过**。
  - `packages/db/src/connect.ts:116-121` 的 `assertValidDbEntry(entry)` 使用 `typeof entry !== 'string' || !Object.hasOwn(DB_ENTRIES, entry)` 做严格白名单校验，在建连接池与发 SQL 前拦截 `undefined`、`null`、`''`、`' '`、大小写错误（`'ADMIN'` / `'EDGE'`）、前后空白（`' admin '`）、未知值、数组/对象以及 `Object.prototype` 属性键（`'toString'` / `'constructor'` / `'valueOf'` / `'__proto__'`）。
  - `connectFromEnv`（`connect.ts:225-253`）首先拦截非普通对象/数组/缺失的 `opts`，再经 `assertValidDbEntry` 校验 `opts.entry`；第 232 行 `if (entry === 'all' && env.APP_PROFILE !== 'local')` 确保在生产、staging、test、未设、空串或 `'LOCAL'` 等一切非 `'local'` 档位请求 `all` 入口时于建池前立即抛错。
  - `createEntryDb`（`connect.ts:259-262`）先调用 `assertValidDbEntry(entry)`，再显式传 `{ roles: DB_ENTRIES[validEntry].roles, entry: validEntry }` 给 `createDb`，消除退化为 `createDb` 缺省 `all` 角色的风险。
  - `assertAppIdentity`（`connect.ts:123-125`）发查询前同样经过 `assertValidDbEntry(entry)` 校验，并将已校验值用于 `expected` 与报错信息。
  - `packages/db/src/index.ts:18` 仅导出 `type ConnectOptions, connectFromEnv, DB_ENTRIES, type DbEntry`，未暴露 `createDb` 或 `createEntryDb` 绕过通道。

### 2. 全仓调用点审计（`apps/*` 与 `packages/*`）
- **通过**。经 `git grep -n -E "connectFromEnv|createEntryDb"` 与 `git grep -n -E "createDb\("` 全仓排查：
  - `apps/admin/src/server/db.ts:16`：显式传入 `{ entry: entry() }`（默认 `'admin'`，并经 `Object.hasOwn(DB_ENTRIES, v)` 校验）。
  - `apps/ops/src/server/db.ts:16`：调用 `packages/db-repositories/src/ops-platform-wiring.ts:233` 的 `connectOpsDbFromEnv`，固定传入 `{ entry: 'ops', env }`。
  - `apps/storefront-worker/src/server-runtime.ts:403`：固定传入 `{ entry: 'edge', env: env as NodeJS.ProcessEnv }`。
  - `packages/db-repositories/scripts/seed-local-demo.ts:28`：仅在 `isLocalDemoSeedAllowed(process.env.APP_PROFILE)` 通过后，显式传入 `'all'` 或 `'worker'`，且非 `local` 仍受 `connectFromEnv` 拦截。
  - `packages/db-repositories/scripts/` 其余脚本（`check-payment-sandbox-local.ts`、`notification-failed-count.ts`、`preview-inquiry-overdue-local.ts`、`rollup-pageviews-local.ts`、`store-social-post-metric.ts`）均固定传入 `{ entry: 'worker' }`。
  - `packages/api-server/` 下无 `connectFromEnv`、`createEntryDb` 或 `createDb` 直接调用。
  - 业务源码（非测试文件）中不存在 `createDb(` 直接绕过调用；`createDb` 仅在 `packages/db/src/connect.ts`、`packages/db/src/testing.ts` 及各包 `tests/` 中出现。

### 3. 测试锁完整性校验
- **通过**。`sha256sum packages/db/tests/fix-db-entry-runtime-guard.test.ts` 结果为 `a86cc846c03a2a4e62d4b3e4509bca8e98675a7ff93a0620a5b819cc22650226`，与 `.eng/test-locks/fix-db-entry-tests.json` 完全一致。

## 三、实测命令与取证结果

在独立工作树 `/tmp/wt-xr-fix-db-entry`（基线 `f26cd030`，含 PR #1448 合并提交 `9e1b6bb1`）执行：

| 命令 | 结果 |
|---|---|
| `pnpm --filter @platform/db exec tsc --noEmit` | 退出码 `0`（零类型错误） |
| `pnpm --filter @platform/db test -- tests/fix-db-entry-runtime-guard.test.ts tests/fix-db-entry.test.ts tests/connect.test.ts` | 退出码 `0`；全包 `25 passed (25)` test files，`545 passed \| 6 skipped (551)` tests，耗时 `220.14s`；其中 `tests/fix-db-entry-runtime-guard.test.ts` `7 passed`、`tests/fix-db-entry.test.ts` `18 passed`、`tests/connect.test.ts` `62 passed` |
| `sha256sum packages/db/tests/fix-db-entry-runtime-guard.test.ts` | 与 `.eng/test-locks/fix-db-entry-tests.json` 哈希一致 |

注：该包 `package.json` 的 `test` 脚本跑的是全量 `vitest run`，透传参数后实际执行并全绿通过了全部 25 个测试文件（含新增锁定测试、既有 `fix-db-entry.test.ts` 与 `connect.test.ts`）。

## 四、非阻塞边界缺口与后续纵深防御建议

未发现阻塞合并或上线的高危/安全/数据隔离缺陷，记录 2 项低危纵深防御建议供后续分片参考：

| 编号 / 严重度 | 文件与位置 | 观察与建议 |
|---|---|---|
| F1 / 低（纵深防御） | `packages/db/src/client.ts:110-113` | `createDb` 虽未从 `@platform/db` 主入口导出且所有业务连接均经 `connect.ts` 的 `assertValidDbEntry` 拦截，但 `createDb` 内部仍保留 `const entry = opts.entry ?? 'all'` 以及 `entry in DB_ENTRIES`（未用 `Object.hasOwn` 且未命中时回退至 `DB_ROLES`）。建议后续收紧内部默认/校验以防止包内或测试夹具误用。 |
| F2 / 低（纵深防御） | `apps/admin/src/server/db.ts:7-11` | `entry()` 读取 `process.env.DB_ENTRY ?? 'admin'` 且允许任意 `Object.hasOwn(DB_ENTRIES, v)` 值（虽非 `local` 下 `all` 会被 `connectFromEnv` 拒绝，且 `assertAppIdentity` 会校验登录角色闭包）。建议商户后台进程如无特殊需求可进一步将允许值收敛至 `'admin'`（或在 `APP_PROFILE=local` 外禁止覆盖）。 |

## 五、复核结论

PR #1448（`FIX-DB-ENTRY`）已正确实现 `connectFromEnv`、`createEntryDb` 与 `assertAppIdentity` 的运行时 fail-closed 入口守卫，全仓调用点无漏传或绕过通道，`@platform/db` 类型检查与全量测试（含新增锁定测试）实测全绿，测试锁 SHA256 一致，评审结论为 `APPROVED`。
