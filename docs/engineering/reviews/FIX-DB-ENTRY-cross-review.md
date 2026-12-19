# 交叉评审报告：XR-FIX-DB-ENTRY · 收紧 `connectFromEnv` / `createEntryDb` / `assertAppIdentity` 数据库进程入口运行时失败关闭守卫

- 评审任务：`XR-FIX-DB-ENTRY`
- 任务编号：`FIX-DB-ENTRY`（PR #1448，合并提交 `9e1b6bb1`，实现提交 `178d65ab`，实现分支 `agent/agy4-fix-db-entry`）
- 实现作者（actor）：`gemini-agy4`
- 评审作者（actor）：`gemini-agy6`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、非 `agy4` 异体工位（`gemini:agy6`，工作分支 `agent/xr-fix-db-entry`）执行，逐行复核 PR #1448 合并提交 `9e1b6bb1` 的全部 4 个变更文件（`+345 / -9`），并全仓扫描 `apps/` 与 `packages/` 所有非测试 `connectFromEnv` / `createEntryDb` / `createDb` 调用点：

1. `packages/db/src/connect.ts`（`+27 / -6`）：新增 `describeDbEntryValue` 与 `assertValidDbEntry`（`typeof entry === 'string' && Object.hasOwn(DB_ENTRIES, entry)`），在 `connectFromEnv`、`createEntryDb` 与 `assertAppIdentity` 三处统一强制运行时入口校验；
2. `packages/db/tests/fix-db-entry-runtime-guard.test.ts`（`+300` 行，7 组运行时失败关闭与四类生产入口最小权限边界验收测试）；
3. `.eng/test-locks/fix-db-entry-tests.json`：独立测试锁清单（SHA-256 `a86cc846c03a2a4e62d4b3e4509bca8e98675a7ff93a0620a5b819cc22650226`），同时完整保留既有 `.eng/test-locks/locks-fix-db-entry-tests.json`（`packages/db/tests/fix-db-entry.test.ts` 18 项用例）零改动；
4. 全仓生产调用方穿透复核：`apps/admin/src/server/db.ts`（默认 `'admin'` + `Object.hasOwn(DB_ENTRIES, v)`）、`apps/storefront-worker/src/server-runtime.ts`（固定 `entry: 'edge'`）、`packages/db-repositories/src/ops-platform-wiring.ts`（固定 `entry: 'ops'`）及 `packages/db-repositories/scripts/*.ts`（显式 `entry: 'worker'`）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：本单不新增或修改数据库迁移，直接加固整个数据访问底座的进程级 RLS 角色隔离边界。非 `local` 进程只能绑定 `edge`（仅 `app_public`）、`admin`（仅 `app_user` + `app_auth`）、`ops`（仅 `app_platform` + `app_auth`）或 `worker`（仅 `app_user` + `app_platform`），彻底杜绝因 JS 运行时未传或错传 `entry` 而静默退化至全功能 `all` 角色、进而越界开启跨角色事务的风险。
- [x] **权限矩阵**：严格对齐 `packages/db/src/entries.ts`（`DB_ENTRIES`）与 `packages/db/src/client.ts:188-193`（`programSessionEntries` / `systemEntries` 仅开放给 `worker` 与本机 `all`）：① `@platform/db` 主入口 `packages/db/src/index.ts` 仅导出 `connectFromEnv`（不导出 `createDb` 或 `createEntryDb`）；② `edge` / `admin` / `ops` 入口尝试调用 `asTenant({ actor: 'SYSTEM' | 'BUYER' })` 或 `asSystem(...)` 均在建事务与发 SQL 前被确定性拦截；③ `entry === 'all'` 在 `env.APP_PROFILE !== 'local'`（未设、空串、`production`、`staging`、`LOCAL` 等）下一律在建连接池前拒绝。
- [x] **幂等性**：`assertValidDbEntry` 与 `connectFromEnv` 前置参数校验均为纯同步确定性断言：校验未通过时保证 `createPgPool` 调用次数为 `0`、`pool.query` 调用次数为 `0`（锁测实测验证），不产生孤儿连接池或半初始化状态；`assertAppIdentity` 失败路径维持 `await pool.end().catch(() => {})` 安全回收。
- [x] **错误处理**：严格失败关闭（fail-closed）。`connectFromEnv` 对 `opts` 为 `undefined`/`null`/原始类型/`Array`，以及 `connectFromEnv`、`createEntryDb`、`assertAppIdentity` 对 `entry` 为缺失、空串、未知值、大小写偏离（`'ADMIN'`）或 `Object.prototype` 原型键（`'toString'`、`'constructor'`、`'__proto__'`、`'valueOf'`）一律抛出明确可读的业务 `Error`（而非原生空指针 `TypeError`），零静默吞错。
- [x] **敏感数据**：`describeDbEntryValue` 与 `connectFromEnv` 错误信息仅输出入口参数描述或 `APP_PROFILE` 名称，绝不拼入或回显 `DATABASE_URL` 连接串与口令；测试使用 `postgres://fix-db-entry-runtime-guard.invalid/app` 合成地址，符合 J2-08（`secret-scan` 0 命中）。
- [x] **规格逐条对照**：完整对齐 `WAVE4-LAUNCH-PLAN-2026-12-18.md` P0-4 与 `.eng/state.json` `FIX-DB-ENTRY` 验收标准；新旧两份独立测试锁清单（`.eng/test-locks/fix-db-entry-tests.json` 与 `.eng/test-locks/locks-fix-db-entry-tests.json`）SHA-256 指纹均核验通过。

## 三、发现清单

未发现任何高危（High）或中危（Medium）缺陷；记录 1 项低危纵深防御观察：

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低（观察 O-01） | `packages/db/src/client.ts:111-112` | 包内部辅助函数 `createDb`（未从 `@platform/db` 主入口导出，仅测试夹具 `testing.ts` 与 `connect.ts` 内部调用）仍保留 `entry in DB_ENTRIES` 判断；由于对外入口 `connectFromEnv` 与子路径 `createEntryDb` 均已前置 `Object.hasOwn(DB_ENTRIES, entry)` 硬校验，不存在原型链绕过路径，后续可在内部 `client.ts` 同步换用 `Object.hasOwn` 保持风格一致。 | 读代码 + 导出面核验 | 非阻塞（外部入口已 100% 拦截） |

## 四、核验命令记录

- 测试文件指纹核验：
  - `node tools/eng/collab.mjs verify-tests .eng/test-locks/fix-db-entry-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
  - `node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-db-entry-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 类型检查：`pnpm --filter @platform/db run typecheck` → `tsc -p tsconfig.json` 零错误通过
- 锁定验收测试与 `@platform/db` 全量回归实测：
  - `pnpm --filter @platform/db exec vitest run tests/fix-db-entry.test.ts tests/fix-db-entry-runtime-guard.test.ts` → `2 passed (2)` 测试文件、`25 passed (25)` 用例全绿
  - `pnpm --filter @platform/db run test` → `25 passed (25)` 测试文件、`545 passed` 用例全绿（零回归）
- 全仓调用点扫描：`rg -n "connectFromEnv|createEntryDb|createDb\(" apps/ packages/ -g "!**/tests/**" -g "!**/*.test.*"` → 确认全部生产入口均显式指定最小权限 `entry`
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-DB-ENTRY-cross-review.md` → `ok: true`
- 统一门禁与密钥扫描：`pnpm lint`、`node tools/accept/secret-scan.mjs`（对应 CI `pnpm accept`）→ 全部通过
