# 独立交叉评审报告：OPS-CHARGEBACK-CASE

- **实现作者**: `gemini-agy2`
- **评审作者**: `gemini:agy4`
- **目标任务**: `OPS-CHARGEBACK-CASE`（模块 `E4` / 优先级 `P1`）
- **目标 PR / 合并提交**: PR #1411 / `328b7477c1987134d02f23f227175c7d435e8bc8`（`2026-12-18T13:27:27Z`，分支 `agent/agy2-ops-chargeback-case`）
- **评审结论**: `APPROVED`
- **评审日期**: 2026-12-20

## 1. 租户隔离

- `apps/ops/src/app/chargeback-cases/page.tsx` 通过 `requireChargebackCasesOpsSession('/chargeback-cases')` 强制运营 2FA 会话守卫（未登录或未过 MFA 重定向 `/login`），结合 `isPaymentGatewayLiveConfigured()` 诚实呈现沙箱/实盘模式。
- 拒付专案按商户租户与 `disputeId` 隔离管理，所有展示标识经 `toShortEntityRef` 与 `toDomSafeKey` 脱敏。

## 2. 权限矩阵

- `chargeback-case-model.ts` 严格限制只读审计角色（`REVIEWER` / `OPS_READONLY` / `OPS_SUPPORT` / `SUPPORT` / `VIEWER`）禁止写操作（`forbidden_readonly_role`）。
- 商户收款限制处置（维持限制或限定日额度恢复）强制要求双人异体复核（发起人自审返回 `self_review_forbidden`），并通过原生 `<dialog>` 确认生效。

## 3. 幂等性

- 同一外部 `disputeId` 渠道回调幂等归并至原专案，绝不新建重复专案，仅累加 `deduplicatedCallbackCount` 与回调时间线回执（`CALLBACK_DEDUPLICATED`）。
- 举证截止时间（`nowMs > evidenceDeadlineMs`）执行硬性阻断（`deadline_passed`），三项法定举证（`proforma_invoice`、`communication_log`、`delivery_receipt`）缺项时返回 `evidence_incomplete`。
- 全链路采用无损 `BigInt` 整数最小货币单位核算，并按 `Asia/Kuala_Lumpur`（UTC+8）统一格式化。

## 4. 错误处理

- 目录配备独立 `loading.tsx` 与 `error.tsx` 边界，覆盖五类显式视图态；静态扫描危险 DOM 调用与硬编码色值命中数为 `0`。

## 5. 敏感数据

- 禁止原始 36 位 UUID 落入提交理由或回执（`raw_uuid_forbidden` + `scrubRawUuids`）；密钥扫描 0 处疑似密钥。

## 6. 规格逐条对照

- 交付物完整覆盖 `apps/ops/src/app/chargeback-cases/{page.tsx,loading.tsx,error.tsx,ops-route-session.ts,chargeback-case-model.ts,chargeback-case-workbench.tsx,chargeback-review-dialog.tsx,payment-sandbox-evidence.ts,messages.en.json,messages.zh-CN.json}`。
- 中英文 `messages.*.json` 键值 **130/130 完全对称**；锁测清单 `.eng/test-locks/ops-chargeback-case-tests.json` 通过 `verify-tests`（`ok: true, checked: 1, mismatches: []`），单测 **12/12 全部通过**，`apps/ops` `tsc --noEmit` 退出码 `0`。

## 评审发现（Findings）

- **阻断项**: 无。
- **非阻断观察项**: 无。
