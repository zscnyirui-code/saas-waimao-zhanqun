# 交叉评审报告：FIX-FRZ-06-B · 档位失败关闭、签名密钥校验与 requestId 规范化

- 任务编号：`FIX-FRZ-06-B`
- 交叉评审任务：`XR-FIX-FRZ-06-B`
- 实现作者（actor）：`claude`（实现分支 `claude/project-thread-du7ewm-xr`，PR `#48`，merge commit `ae5727d`）
- 评审作者（actor）：`gemini`（评审分支 `agent/gemini-xr-fix-frz-06-b-1209`）
- 评审结论：`APPROVED`

## 必查六维清单（J2-04）

- [x] **租户隔离**：本修复不新增数据库表；支付会话、退款、查询均继续以 `${tid}\0${requestId}` 严格隔离租户；`createHostedCheckout`、`handleWebhook`、`refundPayment`、`getSession` 统一 `requestId.trim()` 后不再出现带尾空格的脏会话键。
- [x] **权限矩阵**：`packages/adapters/src/guards.ts:31-38` 与 `packages/local-server/src/cluster.ts:138-147` 在 `NODE_ENV`（去空白、不区分大小写）为 `production` 且 `APP_PROFILE` 未设置或为空白时均失败关闭，不再退回 `local` 档位；`production` 档位继续禁止启用沙盒适配器。
- [x] **幂等性**：`createHostedCheckout`（`mail-payment-social-kyb.ts:288-305`）与 `handleWebhook`（L354）、`refundPayment`（L436）、`getSession`（L475）全链路统一对 `requestId` 执行 `trim()`，彻底修复原 L1（`'R1 '` 绕过同单冲突检查导致建出无法推进的孤儿单）。
- [x] **错误处理**：`resolveAppProfile` 与 `assertBootEnvironment` 失败关闭抛出确定性 `AppError('precondition_failed', ...)`；`resolveHmacKeyMaterial` 对 `staging`/`production` 传入空串、公开开发种子（`LOCAL_DEV_HMAC_SEED` 及 `/^local-[a-z-]*seed$/i`）、短于 16 字符密钥或含控制/零宽字符密钥均抛出确定性 `AppError('precondition_failed', ...)`。
- [x] **敏感数据**：`assertNoCardholderData` 守卫保持完整；`staging`/`production` 彻底阻断公开开发种子与过短弱密钥，消除原 M1 伪造回调与存储签名 URL 风险；所有测试均使用合成测试数据，无真实商户数据（J2-08）及明文密钥。
- [x] **规格逐条对照**：对照 `docs/engineering/reviews/FIX-FRZ-06-cross-review.md` 中 M1、L1、L4 逐条核验全部落实；锁定清单 `.eng/test-locks/locks-fix-frz-06-b-tests.json` 指纹 2/2 一致，`@platform/adapters` 930/930 与 `@platform/local-server` 23/23 全绿。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| Low | `packages/adapters/src/mail-payment-social-kyb.ts:474-476` | **F1（观察项）**：`getSession(tenantId, requestId)` 已对 `requestId` 做 `trim()`，但未像 `createHostedCheckout`/`refundPayment` 那样对 `tenantId` 调用 `assertValidTenantId`（只读查询，传入带空白的 `tenantId` 时返回 `null`，无越权或数据污染风险）。 | 读代码推断 | 低级观察，不阻塞通过 |

## 核验命令记录

- 测试文件指纹核验：
  - `node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-frz-06-b-tests.json` → `{"ok": true, "checked": 2, "mismatches": []}`
- 包级全量测试：
  - `pnpm --filter @platform/adapters test` → `13 passed (13)`，`930 passed (930)`（其中 `fix-frz06b.test.ts` 30/30）
  - `pnpm --filter @platform/local-server test` → `2 passed (2)`，`23 passed (23)`（其中 `fix-frz06b-boot.test.ts` 9/9）
- M1 / L4 独立复现验证（`env -u APP_PROFILE -u PLATFORM_SIGNING_SECRET NODE_ENV=production`）：
  - `resolveAppProfile()` → 抛 `precondition_failed`
  - `createAdapterSuite()` → 抛 `precondition_failed`
  - `resolveHmacKeyMaterial('staging', 'local-dev-hmac-seed')` → 抛 `precondition_failed`
  - `resolveHmacKeyMaterial('production', '123456789012345')` → 抛 `precondition_failed`
- 评审报告结构校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-FRZ-06-B-cross-review.md`
