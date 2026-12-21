# 独立交叉评审报告：ADM-WALLET-LIVE

- **实现作者**: `gemini-agy2`
- **评审作者**: `gemini:agy4`
- **目标任务**: `ADM-WALLET-LIVE`（模块 `A5` / 优先级 `P1`）
- **目标 PR / 合并提交**: PR #1418 / `276831c7e64520c9547f47e6e3c58dcab60734d1`（`2026-12-18T13:33:40Z`，分支 `agent/agy2-adm-wallet-live`）
- **评审结论**: `APPROVED`
- **评审日期**: 2026-12-20

## 1. 租户隔离

- `apps/admin/src/app/wallet/usage-ledger/page.tsx` 通过 `requireSession()` 与 `isUnprovisionedLocalDemoSession(session)` 守卫会话，并通过 `buildScopeHashKey(session.tenantId, session.userId, locale)` 生成确定性哈希作用域键，零原始租户/用户 UUID 透传至客户端。

## 2. 权限矩阵

- `wallet-live-model.ts` 通过 `canWrite` 门控开票申请与账单争议提交；`canDispute` 控制仅已结算且符合条件的消耗记录可发起争议工单，避免越权或重复提交争议。
- 严格区分未连接状态（`connected: false` / `null` 展示 `—`）与真实零余额（`0n` / `isZeroBalance: true`），诚实引导充值而不伪造数据。

## 3. 幂等性

- 金额运算全程采用无损 `BigInt` 最小货币单位（上限 `MAX_INVOICE_MINOR_UNITS`），结合 `@platform/core` 的 `currencyExponent` 与 `isWalletCurrency` 精确解析并附带安全 `toJSON` 序列化。
- 税号校验、开票金额上限（`AMOUNT_EXCEEDS_AVAILABLE`）与争议原因枚举（`DISPUTE_REASON_CODES`）均为纯函数确定性校验。

## 4. 错误处理

- 目录配备独立 `loading.tsx` 与 `error.tsx` 安全边界；表单字段校验输出精确错误码（`InvoiceFieldErrors` / `DisputeFieldErrors`），无内部堆栈泄漏。
- 静态扫描危险 DOM 调用与硬编码十六进制色值命中数为 `0`。

## 5. 敏感数据

- `toShortWalletRef` 与 `redactRawUuids` 基于 `fnv1aShortCode` 将所有 36 位原始 UUID 替换为短引用码（`USG-` / `TSK-` / `INV-` / `DSP-` / `ADJ-` / `SCP-`）。
- 密钥扫描（`secret-scan.mjs`）0 处疑似密钥。

## 6. 规格逐条对照

- 交付物完整覆盖 `apps/admin/src/app/wallet/usage-ledger/{page.tsx,loading.tsx,error.tsx,wallet-live-model.ts,wallet-live-workbench.tsx,wallet-invoice-dispute-dialog.tsx,messages.en.json,messages.zh-CN.json}`。
- 顶部提供 4 个 `min-h-11` 导航链接（`/wallet`、`/wallet/transfer`、`/wallet/billing`、`/wallet/cost-cap`）；中英文 `messages.*.json` 键值 **147/147 完全对称**。
- 锁测清单 `.eng/test-locks/adm-wallet-live-tests.json` 通过 `verify-tests`（`ok: true, checked: 1, mismatches: []`），单测 **12/12 全部通过**，`tsc --noEmit` 退出码 `0`。

## 评审发现（Findings）

- **阻断项**: 无。
- **非阻断观察项**: 无。
