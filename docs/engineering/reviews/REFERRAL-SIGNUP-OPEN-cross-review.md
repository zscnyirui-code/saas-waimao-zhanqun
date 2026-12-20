# 独立交叉评审报告：REFERRAL-SIGNUP-OPEN

- **评审任务 ID**：`XR-REFERRAL-SIGNUP-OPEN`
- **原任务 ID**：`REFERRAL-SIGNUP-OPEN`（PR #1444，合并提交 `b3076af8ae0ef3ed4ecc6f39a87adae262e77274`，锁测清单 `.eng/test-locks/referral-signup-open-tests.json`）
- **实现作者（actor）**：`gemini-agy2`
- **评审作者（actor）**：`gemini-agy4`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 评审范围

- `apps/admin/src/app/signup/signup-model.ts`
- `apps/admin/src/app/signup/signup-referral-binding.ts`
- `apps/admin/src/app/signup/signup-workbench.tsx`
- `apps/admin/src/app/signup/messages.en.json`
- `apps/admin/src/app/signup/messages.zh-CN.json`
- `apps/admin/tests/referral-signup-open.test.ts`
- `.eng/test-locks/referral-signup-open-tests.json`

## 2. 核验命令实测记录

1. `node tools/eng/collab.mjs verify-tests .eng/test-locks/referral-signup-open-tests.json`
   - 结果：`ok: true, checked: 1, mismatches: []`（退出码 `0`）
2. `(cd apps/admin && ./node_modules/.bin/vitest run tests/referral-signup-open.test.ts && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)`
   - vitest：`1 passed (1)`，`6 passed (6)`（退出码 `0`）
   - tsc：`tsconfig.json --noEmit` 零报错（退出码 `0`）
3. `node tools/eng/collab.mjs verify-review docs/engineering/reviews/REFERRAL-SIGNUP-OPEN-cross-review.md`
   - 结果：通过（`APPROVED`）
4. `node tools/accept/secret-scan.mjs`
   - 结果：零命中通过
5. 源码静态扫描（`apps/admin/src/app/signup/*.ts*`）
   - 危险 DOM/脚本调用与硬编码十六进制色值：零命中（`static_hits=0`）
   - 双语消息对称性：`messages.en.json` 与 `messages.zh-CN.json` 均为 122 键，差集为 0（100% 对称）

## 3. J2-04 六维清单

### 租户隔离
- `tryBindReferralAtSignupInTx` 在开户平台事务内接收明确的 `referredTenantId` 与归一化 8 位十六进制推荐码（`REFERRAL_CODE_RE = /^[0-9A-F]{8}$/`），并通过 `bindReferralAtSignupInTx` 映射 `SELF_REFERRAL`、`SHARED_MEMBER`、`SAME_LEGAL_NAME`、`CYCLE` 等反作弊隔离原因码。
- `RESERVED_WORKSPACE_SLUGS` 严格保留 28 个系统子域（`admin`/`api`/`www`/`ops` 等），阻断租户抢注平台保留域。

### 权限矩阵
- 严守 `/signup` 开户前端与事务适配边界，未越权修改后端鉴权或跨租户仓储表结构；4 份必签法律协议（`TERMS`/`PRIVACY`/`ACCEPTABLE_USE`/`DPA`）版本台账约束完整。

### 幂等性
- `tryBindReferralAtSignupInTx` 对 `null`/`undefined`/空白推荐码直接返回 `{ attempted: false, bound: false, skipped: true }`，不发起多余数据库写操作；已绑定场景映射 `ALREADY_BOUND` / `HAS_WALLET_ACTIVITY`，避免重复绑定。

### 错误处理
- `tryBindReferralAtSignupInTx` 将 `bindReferralAtSignupInTx` 调用完整包裹在 `try/catch` 内，无论输入格式非法、数据库触发器拒绝或异常抛出，均返回结构化 `SignupReferralBindingResult`（10 类规范 `ReferralReasonCode`），绝不抛错阻断开户主流程。

### 敏感数据
- `signup-model.ts` 提供 `containsRawUuid`、`redactRawUuid` 与 `isSafeHandoffToken` 严格拦截 36 位原始 UUID 进入前端展示或交接令牌；`secret-scan.mjs` 扫描零命中。

### 规格逐条对照（含开放注册裁定 / Tokens v2 / 双语对称）
- **选填推荐码与事务不阻断**：完全符合开放免费注册与推荐码选填透传规格，无推荐码直接跳过，推荐码异常不影响开户成功。
- **Tokens v2 与双语对称**：零硬编码十六进制色值，零危险 DOM 调用；`messages.en.json` 与 `messages.zh-CN.json` 共 122 键 100% 对称。

## 4. 发现清单表

| 编号 | 级别 | 位置 | 描述 | 状态 |
| --- | --- | --- | --- | --- |
| — | Info | 全量评审范围 | 逐行代码审阅、6 项锁测、类型检查与静态扫描均未发现阻塞性或功能性缺陷。 | 无阻塞项 |

## 5. 结论

经独立源码审阅与本地门禁实测，任务 `REFERRAL-SIGNUP-OPEN`（PR #1444）完整落实了商户后台注册页选填推荐码透传与开户事务非阻断绑定适配，6 项锁测与 `tsc --noEmit` 全部通过，评审结论为 `APPROVED`。
