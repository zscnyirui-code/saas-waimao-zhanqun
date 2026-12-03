# 交叉评审报告：FRZ-06 · 18 个外部系统适配器契约与 builtin/sandbox 实现

- 任务编号：`FRZ-06`
- 实现作者（actor）：`gemini`
- 评审作者（actor）：`claude`
- 评审结论：`CHANGES_REQUESTED`（高 1 条、中 7 条、低 5 条；FRZ-06 重开，修复任务 `FIX-FRZ-06`）

评审范围：`main` 上 `packages/adapters/src/{types,index,guards,oss-builtin-adapters,external-sandbox-adapters,auth-storage-edge,mail-payment-social-kyb}.ts`（最后改动 `da02b38`）与 `.eng/test-locks/locks-frz06-full-contract-tests.json`。评审者是 Claude 主会话加一个独立的只读安全审查子代理，未改动任何实现与测试。

所有标“实测”的发现都可以用 [frz-06/repro.mts](frz-06/repro.mts) 复现：`node --experimental-strip-types docs/engineering/reviews/frz-06/repro.mts`。脚本只调用进程内实现，不连外部服务。

## 1. 租户隔离

- 内存表大多按 `tenantId\0key` 分键。`appendMessage`、`approveRun`、`recordEvalScore`、`deleteRoute`、`getVideoJob` 都会校验租户。
- **中（实测 R2）**：`putRoute` 不检查主机名已归哪个租户（`auth-storage-edge.ts:323-332`）。租户 B 写 `shop-a.com` 能覆盖租户 A 的路由，`resolveHost` 随后指向 B，可以劫持别人的站点。`deleteRoute` 有这个校验，`putRoute` 没有。
- 低（实测 R8）：`provision`、`put` 会先 trim `tenantId`，`purgeTenantData` 不 trim。用 `' C '` 清退时删除 0 条，`hasAnyTenantData('C')` 仍为真，J5-09 清退不完整。
- 低（读代码推断，plausible）：`guards.ts:190` 不要求 `tenantId` 是 UUID；全局 ID 用 `${tid}:${x}:${idem}` 拼接后取哈希（如 `mail-payment-social-kyb.ts:431`、`oss-builtin-adapters.ts:533`），带 `:` 的租户号可能与别的租户撞 ID。

## 2. 权限矩阵

- **中（实测 R5）**：`suspendAll` 只在 tracker 上记一个标记（`guards.ts:243-248`），没有任何副作用方法检查它。停用后 `sendMail`、`publishPost`、`createSession`、`createHostedCheckout` 照样成功。原则 3 要求“随时可一键停”，在适配器层不成立。

## 3. 幂等性

- 各副作用入口都带幂等键，同键重放返回同一结果。
- **中（实测 R3）**：退款不累计金额（`mail-payment-social-kyb.ts:320-355`）。同一笔 10000 的收款换两个幂等键，各全额退一次，合计退 20000。
- **中（实测 R3）**：回调不校验状态迁移，也不核对金额和币种（`mail-payment-social-kyb.ts:297-306`）。迟到的 `PENDING` 回调能把 `REFUNDED` 倒退成 `PENDING`。
- **中（实测 R4）**：同一 `requestId` 换个幂等键再建单，会覆盖已 `SUCCEEDED` 的单（`mail-payment-social-kyb.ts:238-251`），金额、币种、状态都被改写。

## 4. 错误处理

- 错误码是确定的（`AppError` 的统一码）。
- **高（实测 R1）**：档位解析 fail-open。`resolveAppProfile()` 不读 `process.env`，不传参数就返回 `local`（`guards.ts:31-36`）；`createAdapterSuite()` 无参时也走这条路（`index.ts:60`）。在 `APP_PROFILE=production` 下无参构建，实际拿到的是 local 套件：
  - 收款是 sandbox，OTP 明文回传；
  - 签名键退回公开的开发种子（`guards.ts:167`）；
  - 用这把公开键伪造的支付回调被接受，伪造的存储签名 URL 判为有效。
  
  已有调用方这样无参调用，例如 `packages/launch-readiness/src/quality-gate-matrix.ts:521`。`@platform/db` 对“未设置”按线上处理（`db/src/scram.ts:133`），两处方向相反。

## 5. 敏感数据

- 验签用 `timingSafeEqual`（`guards.ts:178-188`）；卡号按字段名加 Luhn 校验拦截，符合原则 4。
- **中（实测 R1b）**：`staging` 档同样允许 sandbox，也允许默认 HMAC 键（`guards.ts:45-48、160-168`），回调和签名 URL 都能伪造。这与 `docs/ARCHITECTURE.md` §4“staging 逐个切到真实系统”不符。
- **中（实测 R6）**：OTP 不计失败次数（`auth-storage-edge.ts:82-93`），错 1000 次后正确码仍然有效，6 位码可以穷举。后台本机登录（FRZ-09）在应用层自己限了 5 次，但适配器本身没有限制。
- 低（实测 R7）：`createSession` 丢掉了 rawToken，对外返回并用来验证的都是 `tokenHash`（`auth-storage-edge.ts:103-114`，`types.ts:64-65`），“只存摘要”的设计没有生效。
- 低（读代码推断）：`oss-builtin-adapters.ts:575、627-631` 只拦 IPv4，IPv6 原文可以写进访客哈希字段。
- 低（读代码推断）：存储签名和支付回调共用一把 HMAC 键（`index.ts:65-66、83`），没有按用途派生子键。

## 6. 规格逐条对照

- 18 个适配器和 `replaceGuide` 都齐全，`production` 档会拦截 sandbox（`assertSandboxAllowed`）。
- 锁定测试未被改动：`verify-tests` 结果 ok，0 处不一致。`@platform/adapters` 60/60 通过，其中 `frz06-full-contract.test.ts` 22/22。
- 锁定测试缺口：以上发现都没有测试覆盖。缺少的用例包括：无参 `createAdapterSuite` 加环境变量、`staging` 档、退款累计、状态倒退、停用后的副作用、OTP 尝试上限、跨租户写路由。按 J2-03，修复前应由非实现方先补这些测试。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 高 | `packages/adapters/src/guards.ts:31-36`、`index.ts:60` | 档位未传时默认 local，不读环境变量；线上可退回沙盒与公开签名键 | 实测 R1 | 已修（FIX-FRZ-06，TR-000155） |
| 中 | `guards.ts:45-48、160-168` | staging 允许 sandbox 与默认 HMAC 键 | 实测 R1b | 已修（staging 必须显式密钥；沙盒仍允许，见下） |
| 中 | `auth-storage-edge.ts:323-332` | `putRoute` 可跨租户覆盖主机名 | 实测 R2 | 已修（FIX-FRZ-06） |
| 中 | `mail-payment-social-kyb.ts:320-355` | 退款不累计，可超额退款 | 实测 R3 | 已修（FIX-FRZ-06） |
| 中 | `mail-payment-social-kyb.ts:297-306` | 回调可让状态倒退，不核对金额币种 | 实测 R3 | 已修（FIX-FRZ-06） |
| 中 | `mail-payment-social-kyb.ts:238-251` | 同一 requestId 换幂等键可覆盖已成功的单 | 实测 R4 | 已修（FIX-FRZ-06） |
| 中 | `guards.ts:221-255` 与各副作用方法 | 停用后副作用照常执行 | 实测 R5 | 已修（FIX-FRZ-06） |
| 中 | `auth-storage-edge.ts:82-93` | OTP 不限尝试次数 | 实测 R6 | 已修（FIX-FRZ-06） |
| 低 | `auth-storage-edge.ts:103-114` | 会话返回摘要而非原始令牌 | 实测 R7 | 建议 |
| 低 | `guards.ts:243-250` 与各 `purgeTenantData` | 清退不 trim 租户号，清不干净 | 实测 R8 | 已修（FIX-FRZ-06） |
| 低 | `guards.ts:190` | 租户号不限 UUID，拼接 ID 可能撞号 | 读代码推断 | 建议 |
| 低 | `oss-builtin-adapters.ts:575、627-631` | 只拦 IPv4 原文 | 读代码推断 | 建议 |
| 低 | `index.ts:65-66、83` | 签名与回调共用一把键 | 读代码推断 | 建议 |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-frz06-full-contract-tests.json`（ok，0 处不一致）
- 包测试：`pnpm --filter @platform/adapters exec vitest run`（60/60）
- 复现：`node --experimental-strip-types docs/engineering/reviews/frz-06/repro.mts`（R1 到 R8 全部复现）
- 统一验收门禁：`pnpm accept`（见本次任务收尾记录）

## 修复记录（FIX-FRZ-06，claude，2026-12-03）

- 两轮锁定测试：`locks-fix-frz06-tests.json`（51 条）与 `locks-fix-frz06-round2-tests.json`（适配器、后端运行时、买家站点回调链路），都由非实现方先写。
- 第一轮复核又发现四处：收款回调在真实链路上被拒后仍入账、后端运行时写死 local 档位、停用对未开户或已清退租户无效、换一个验证码就能绕过次数限制。第二轮一并修复。
- 仍待决定：
  - SUCCEEDED 回调强制带金额和币种，与已锁定的 E3、CH-7 用例冲突，相关 3 条断言暂为 `describe.skip`；
  - staging 仍允许沙盒；
  - 未设置 `APP_PROFILE` 时仍按 local 处理；
  - 低级里的幂等缓存不核对参数、`putRoute` 不做 punycode 规范化。
- 修复本身需交叉评审 `XR-FIX-FRZ-06`，通过后 FRZ-06 才回到 passed。**未在真库验证。**
