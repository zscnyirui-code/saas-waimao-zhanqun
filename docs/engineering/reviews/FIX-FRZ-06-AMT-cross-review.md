# 交叉评审报告：FIX-FRZ-06-AMT · 收款成功回调金额与币种强制校验

- 任务编号：`FIX-FRZ-06-AMT`
- 实现作者（actor）：`claude`
- 评审作者（actor）：`gemini`
- 评审结论：`APPROVED`

评审范围：PR #34（合并提交 `556715f`）中涉及 `FIX-FRZ-06-AMT` 的代码与测试，涵盖 `packages/adapters/src/{types,guards,mail-payment-social-kyb}.ts`、`packages/trade-payments/src/{types,milestones-and-reconcile}.ts`、`apps/storefront-worker/src/webhook.ts`、`packages/orchestration/src/index.ts` 及 `.eng/test-locks/locks-fix-frz06-amt*.json`、`.eng/test-locks/locks-fix-frz06-round2-tests.json`。

## 必查六维清单（J2-04）

- [x] **租户隔离**：适配器层（`packages/adapters/src/mail-payment-social-kyb.ts:158,301,309,318-322`）按 `${tenantId}\0${requestId}` 存储会话、按 `${tenantId}\0${eventId}` 隔离回调去重键；服务层（`packages/trade-payments/src/milestones-and-reconcile.ts:266-277`）先核验 `!req || req.tenantId !== tenantId` 抛出 `not_found`，随后再查询 `processedEventKeys`，防止跨租户抢占或污染 `eventId`。`fix-frz06-amt.test.ts:345-357`、`fix-frz06-amt-r2.test.ts:282-295`、`fix-frz06-amt-r3-webhook.test.ts:319-339` 等跨租户读写与回调拦截用例实测全绿。
- [x] **权限矩阵**：建单、财务核销与退款严格对齐 `packages/core/src/authz.ts`、`TRUST_REQUIREMENTS`（T2）与 `stepUpVerified` 二次认证要求（`milestones-and-reconcile.ts:148-149,430,481-484`）；边缘 Webhook 入口（`apps/storefront-worker/src/webhook.ts:29-43,65,85`）限定专属 `webhookApiDomain`、`POST` 方法与常量时间 HMAC-SHA256 验签，无效签名与奇数长度 hex 签名均返回 `403 forbidden`。
- [x] **幂等性**：被拒事件（缺失金额/币种、金额/币种不符、状态流转非法、手续费越界）在适配器层（`mail-payment-social-kyb.ts:331-363`）与服务层（`milestones-and-reconcile.ts:283-303,339`）均在写入去重键前拦截，不占去重槽位，修正后重发仍可正常入账；合法回调重放返回 `deduplicated: true` 不重复入账。边缘入口（`webhook.ts:70-81,119-125`）与编排门面（`packages/orchestration/src/index.ts:475-514`）先做前置校验并在服务层受理后再同步推进适配器会话，消除分裂状态。
- [x] **错误处理**：`NaN`、`Infinity`、小数、字符串、`0`/`-0`、负数及空白币种均经 `Number.isSafeInteger` / `Number.isInteger` 与 `.trim().toUpperCase()` 严格失败关闭（`milestones-and-reconcile.ts:284-303,383-390`）；主动对账遇到单笔金额异常时跳过该笔且不中断同租户其余正常单据补单。
- [x] **敏感数据**：建单与回调入口均执行 `assertNoCardholderData`（`packages/adapters/src/guards.ts:154`、`mail-payment-social-kyb.ts:236,298`）拦截疑似 PAN；`timingSafeHexEqual`（`guards.ts:181-184`）拒绝奇数长度 hex 字符串，修复尾随半字节截断延展风险；测试均使用运行时生成的合成密钥与脱敏夹具（J2-08）。
- [x] **规格逐条对照**：严格落实所有者 2026-12-03 裁定（成功回调必须带金额与币种，缺失或不符一律拒收不入账）及 `E3-06`、`E3-07`、`E4-01`、`E4-03`、`E4-04`。三轮 TDD 提交链（`96e7714→c01f354`、`3d2d877→95702a4`、`557e826→d8a5ecf`）均满足先锁测试再写实现，获批调整的旧测试无弱化断言（并启用了 `fix-frz06-round2.test.ts:290` 原跳过的 3 条断言），测试锁 SHA-256 核验全部通过。超出本次裁定范围的适配器实收金额接口、对账 `REFUNDED` 分支与真库约束已如实立项至 `FIX-FRZ-06-AMT-B`。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低 | `packages/adapters/src/mail-payment-social-kyb.ts:416-418`、`packages/orchestration/src/index.ts:477,482,496` | `getSession(tenantId, requestId)` 未对入参做 `.trim()`，且编排包装层直接用未 trim 的 `input.tenantId`/`input.paymentRequestId` 查询会话映射。若直接调用 `runtime.tradePayments.ingestPaymentEvent` 传入含首尾空白的标识，服务层 trim 后可入账而包装层会跳过会话同步导致适配器滞留 `PENDING`。 | 读代码推断 | 建议并入 `FIX-FRZ-06-AMT-B` 补齐 `.trim()` |
| 低 | `packages/adapters/src/mail-payment-social-kyb.ts:239,337,369` | 适配器层校验 `amountMinor` 使用 `Number.isInteger` 而非服务层的 `Number.isSafeInteger`；若直接调适配器传入超出 `Number.MAX_SAFE_INTEGER` 的整数（如 `1e20`）会触发浮点精度损失。 | 读代码推断 | 建议并入 `FIX-FRZ-06-AMT-B` 统一为 `Number.isSafeInteger` |
| 低 | `packages/trade-payments/src/store.ts:279-282` | 相邻既有代码：`verifySignedQuoteToken` 比较 hex 签名时未拒绝奇数长度 hex（尾随 1 nibble 会被 `Buffer.from(..., 'hex')` 忽略，不可伪造新令牌但存在表示延展）。 | 读代码推断 | 建议后续复用 `timingSafeHexEqual` |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-frz06-amt-tests.json`（及 `-r2`、`-r3`、`locks-fix-frz06-round2-tests.json`，全部 `ok: true`）
- 专项测试套件实测：`node tools/accept/run.mjs --only test:adapters,test:trade-payments,test:storefront-worker,test:orchestration`（全绿通过）
- 统一验收门禁：`pnpm accept`
