# 交叉评审报告：XR-AUTH-MERCHANT-SESSION-FACTOR-PG · M-A1 商户真实身份会话、`0105` `auth_factor`（TOTP / 恢复码）与 `login_event` PostgreSQL 仓储接线

- 评审任务：`XR-AUTH-MERCHANT-SESSION-FACTOR-PG`
- 任务编号：`AUTH-MERCHANT-SESSION-FACTOR-PG`（Wave 4 P0-2 / `M-A1`，PR #1452，合并提交 `ed44528a3098c8a404ed85c57b8b01ba9ab9d941`，实现分支 `agent/agy1-auth-merchant-session-factor-pg`）
- 实现作者（actor）：`gemini-agy1`
- 评审作者（actor）：`gemini-agy6`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、非 `agy1` 异体工位（`gemini:agy6`，工作分支 `agent/xr-auth-merchant-session-factor-pg`）执行，逐行复核 PR #1452 合并提交 `ed44528a` 的全部变更文件，并穿透核查 `docs/spec/modules/A1-注册与登录.md`（A1-04..A1-08、A1-11、A1-13）与底层迁移 `packages/db/migrations/0105_a1_auth.sql`：

1. `packages/db-repositories/src/merchant-auth-pg.ts`（`1,507` 行）与 `packages/db-repositories/package.json`（新增 `./merchant-auth-pg` 子路径导出，零改动既有主入口签名）；
2. `apps/admin/src/server/auth.ts`（`460` 行）：真库身份认证后端配置、邮箱验证码挑战、`completeEmailLogin`、`completeAdminSecondFactor`、`readSession`、`endSession` 与 `APP_PROFILE=local` 无库演示兼容层；
3. 独立锁定验收测试：`packages/db-repositories/tests/auth-merchant-session-factor-pg.test.ts`（5 组全量迁移 PGlite 用例）、`apps/admin/tests/auth-merchant-session-factor-pg.test.ts`（3 组后台登录 + 2FA 门禁 + 本机回退用例）及 `.eng/test-locks/auth-merchant-session-factor-pg-tests.json`（SHA-256 指纹核验通过）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：不改动已应用数据库迁移，全链路严格运行在 `DB_ENTRY=admin`（仅 `app_user` + `app_auth`，零 `app_platform`）下。① `resolveActiveMerchantMemberships`（`merchant-auth-pg.ts:411-425`）对每条 `ACTIVE` `membership` 均进入 `db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true })` 在租户 RLS 下核实 `tenant.status IN ('ACTIVE', 'ONBOARDING')`（已暂停/关闭租户直接排除）；② `getMerchantLoginLockStatusInDb` 与 `listMerchantLoginEventsInDb` 均在 `db.asTenant(..., { readOnly: true })` 下受 `0105:305-308` `member_logins` 强制 RLS 隔离，严禁跨租户读取他方登录事件；③ `auth_factor` 读写在 `db.asAuth({ userId })` 下受 `0105:264` `auth_own`（`user_id = app_user_id()`）行级隔离，且 AES-256-GCM 密文额外绑定 `merchant:auth_factor:totp:<userId>` AAD，跨用户移植密文解密即抛 `unauthenticated`。
- [x] **权限矩阵**：① `assertMerchantAuthDbEntry` 强制校验 `app_auth` + `app_user` 角色边界，全函数显式拦截 `SYSTEM_STAFF_ID`（`00000000-0000-4000-8000-000000000000`）；② 闭合 A1-06 两步验证强制门禁：已启用 TOTP（`verified_at IS NOT NULL`）的用户在第一因子通过后创建的 `session` 其 `mfa_verified_at` 为 `NULL`，`readMerchantSessionInDb` 默认 `allowPendingMfa !== true` 直接返回 `null`（`apps/admin/src/server/auth.ts:432` `readSession` 因此保持未授权），直至 `completeAdminSecondFactor` 通过 TOTP 或一次性恢复码核验并写入 `mfa_verified_at`；③ 闭合 A1-13 停用即时失效：`readMerchantSessionInDb` 每次校验实时复查 `user_account.erased_at IS NULL`、`membership.status = 'ACTIVE'` 与 `tenant` 活跃态，成员被停用/移除或会话被 `revokeMerchantSessionInDb` 吊销后无需等待 TTL 即刻失效。
- [x] **幂等性**：① TOTP 防重放：`verifyMerchantTotpFactorInDb`（第 1199–1242 行）在同一 `db.asAuth` 事务内以 `SELECT ... FOR UPDATE` 锁定 TOTP 因子行，校验 `row.last_used_at !== null && matchedStep <= previousStep` 拒绝同一或更早 30 秒时间步验证码重放（返回 `replayed_code` 并记 `MFA_FAILED`）；② 恢复码单次消费：`consumeMerchantRecoveryCodeInDb`（第 1342–1365 行）以 `SELECT ... FOR UPDATE` + `UPDATE ... WHERE id = $1 AND used_at IS NULL` 配合 `0105:255` `trg_auth_factor_guard` 数据库触发器双重保证恢复码仅能消费一次，重放返回 `already_used`；③ `revokeMerchantSessionInDb` 带 `AND revoked_at IS NULL` 条件更新，重复注销幂等返回 `false` 且不重复写 `LOGOUT` 事件。
- [x] **错误处理**：默认失败关闭（fail-closed）。① `resolveMerchantTotpCipherKey`（第 286–306 行）在非 `local`/`test` 生产及预发档位缺少 `>= 16` 字符的 `ADMIN_TOTP_ENCRYPTION_KEY` 或 `ADMIN_SESSION_SECRET` 时直接抛 `AppError('precondition_failed')`，绝不回退开发密钥；② `isLoginAvailable` / `assertAvailable`（`auth.ts:132-169`）在非 `local` 档位且未配置 `DATABASE_URL` / PG 后端时抛 `403 forbidden`，严禁降级到本机内存登录；③ `getMerchantLoginLockStatusInDb` 基于只追加 `login_event` 推导 15 分钟窗口内连续 5 次失败锁定（第 6 次起拒绝登录与 TOTP 核验，记录 `locked_15m` 且不延长既有锁定窗口）。
- [x] **敏感数据**：① `0105` `session` 仅存 32 字节 SHA-256 `token_hash`（256-bit CSPRNG 原始令牌仅返回给调用方写 Cookie）；② TOTP 种子经 HKDF-SHA256 派生 32 字节密钥 + `AES-256-GCM`（12 字节随机 IV + 16 字节 AuthTag + `userId` AAD）加密落盘 `secret_enc`，并在 `finally` 块对内存 `seedBytes`、`keyBuf`、`cipherKey` 执行 `.fill(0)` 擦除；③ 恢复码仅存 SHA-256 `code_hash`，`login_event.identifier_hash` 仅存邮箱 SHA-256 摘要（不存明文邮箱）；④ `startEmailLogin`（`auth.ts:239`）仅在 `isLocalProfile()` 为真时返回 `devCode`，`staging` / `production` 档位绝不回显验证码；OTP 比对采用 `timingSafeEqual` 恒定时间比较；测试均使用 `.test` / `.example` 合成夹具（符合 J2-08，`secret-scan` 0 命中）。
- [x] **规格逐条对照**：逐项核对 `A1-注册与登录.md`（A1-04、A1-05 14d 空闲/60d 上限、A1-06 TOTP 绑定与门禁、A1-08 10 个一次性恢复码、A1-11 连续 5 次失败锁 15 分钟、A1-13 成员停用即时失效）与 `WAVE4-LAUNCH-PLAN-2026-12-18.md` P0-2（`M-A1`）验收要求；既有 `apps/admin/tests/frz09-auth.test.ts`（42/42）100% 向后兼容通过；锁单 `.eng/test-locks/auth-merchant-session-factor-pg-tests.json` 双文件 SHA-256 指纹校验通过。

## 三、发现清单

未发现任何高危（High）或中危（Medium）安全、隔离、密码学或状态机缺陷；记录 2 项低危演进观察供下游 UI / 多实例扩展衔接：

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低（观察 O-01） | `packages/db-repositories/src/merchant-auth-pg.ts:1298-1419`、`apps/admin/src/server/auth.ts:84-88` | ① `consumeMerchantRecoveryCodeInDb` 作为 TOTP 锁定/遗失时的应急恢复入口未前置阻断 `locked_15m`（每个恢复码具备 `32^8 = 40 bit` 熵且失败照常记入 `MFA_FAILED`），后续挂载 HTTP 路由时宜配合网关层 IP/会话级速率限制；② `auth.ts` 第一因子邮箱 OTP 挑战暂存于进程内 `globalThis.__adminPgAuth`（10 分钟有效、单挑战限错 5 次，适配单实例 `waimao-admin`），未来多副本水平扩展时将随 Logto（A1-13）或共享存储统一外置。 | 读代码核验 | 非阻塞（单实例与密码学熵安全完备） |
| 低（观察 O-02） | `packages/db-repositories/src/merchant-auth-pg.ts:431, 839` | `0105` `session` 表结构按 `user_id` 建模（无 `tenant_id` 列），`readMerchantSessionInDb` 默认取最早创建的活跃租户成员关系作为主租户上下文；下游 `UI-AU-09`（切换组织）接入时可结合活跃租户选择 Cookie 传入 `preferredTenantId`。 | 读代码 + `0105` 表结构核对 | 非阻塞（符合 `0105` 既有表结构） |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/auth-merchant-session-factor-pg-tests.json` → `{ "ok": true, "checked": 2, "mismatches": [] }`
- 类型检查：
  - `pnpm --filter @platform/db-repositories run typecheck` → `tsc -p tsconfig.json` 零错误通过
  - `pnpm --filter @platform/admin run typecheck` → `tsc -p tsconfig.json` 零错误通过
- PGlite 全量迁移锁定测试与既有认证回归实测：
  - `pnpm --filter @platform/db-repositories exec vitest run tests/auth-merchant-session-factor-pg.test.ts` → `1 passed (1)`，`5 passed (5)`
  - `pnpm --filter @platform/admin exec vitest run tests/auth-merchant-session-factor-pg.test.ts tests/frz09-auth.test.ts` → `2 passed (2)`，`45 passed (45)`（含 `frz09-auth.test.ts` 42/42 零退化）
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/AUTH-MERCHANT-SESSION-FACTOR-PG-cross-review.md` → `ok: true`
- 统一门禁与密钥扫描：`pnpm lint`、`node tools/accept/secret-scan.mjs`（对应 CI `pnpm accept`）→ 全部通过
