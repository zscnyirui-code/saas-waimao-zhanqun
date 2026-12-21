# 独立交叉评审报告：ADM-WALLET-REFUND-INVOICE-UI

- **实现作者**: `gemini-agy2`
- **评审作者**: `gemini:agy4`
- **目标任务**: `ADM-WALLET-REFUND-INVOICE-UI`（模块 `A5` / 优先级 `P1`）
- **目标 PR / 合并提交**: PR #1407 / `f3fc91c9cad176b9518dc64c2f4db862ca64b418`（`2026-12-18T13:33:36Z`，分支 `agent/agy2-adm-wallet-refund-invoice-ui`）
- **评审结论**: `APPROVED`
- **评审日期**: 2026-12-21

## 1. 租户隔离

- `apps/admin/src/app/wallet/refund-invoice-sample/page.tsx` 通过 `requireSession()` 与 `isUnprovisionedLocalDemoSession(session)` 守卫入口，使用确定性 `buildScopeHashKey(session.tenantId, session.userId, locale)` 隔离客户端状态，零原始 36 位 UUID 透传。

## 2. 权限矩阵

- 退款提交由 `canSubmitRefund` 与原生二次确认弹窗（`wallet-refund-confirm-dialog.tsx`）双层门控；单笔消耗争议仅开放给可争议行（`canDispute`）并强制理由长度 `10..500` 字（`MIN_DISPUTE_REASON_LENGTH` / `MAX_DISPUTE_REASON_LENGTH`）。
- 已开具样票附件实施受信 HTTPS 域名白名单（`TRUSTED_SAMPLE_PDF_HOSTS`）+ 签名/扫描状态 + SHA-256 摘要校验，任一校验未通过一律降级为 `blocked` 且绝不暴露下载 URL。

## 3. 幂等性

- 退款试算严格遵循“前端零重算”契约：可退充值额、渠道手续费扣减、不可退赠金与预计实退净额均逐字展示服务端返回；争议与开票申请均输出结构化回执单号（`ticketNo` / `registrationNo`）。

## 4. 错误处理

- 目录配备独立 `loading.tsx` 与 `error.tsx` 安全边界；开票申请严格剥离任何税率百分比字样并校验税号（`TAX_ID_FORMAT_RE`）、抬头与邮箱格式。
- 静态扫描危险 DOM 调用与硬编码十六进制色值命中数为 `0`。

## 5. 敏感数据

- 全局确定性脱敏 36 位原始 UUID（`RFD` / `USG` / `TCK` / `INV` / `SMP` / `FEE` / `GRT` / `SCP`）；未通过安全扫描的样票严禁渲染链接；密钥扫描 0 处疑似密钥。

## 6. 规格逐条对照

- 交付物完整覆盖 `apps/admin/src/app/wallet/refund-invoice-sample/{page.tsx,loading.tsx,error.tsx,wallet-refund-invoice-model.ts,wallet-refund-invoice-workbench.tsx,wallet-refund-confirm-dialog.tsx,wallet-issued-sample-panel.tsx,messages.en.json,messages.zh-CN.json}`。
- 顶部提供 4 个 `min-h-11` 导航链接（`/wallet`、`/wallet/billing`、`/wallet/refund-dispute`、`/wallet/budget-invoice`）；中英文 `messages.*.json` 键值 **129/129 完全对称**且兼容 `zh-TW`。
- 锁测清单 `.eng/test-locks/adm-wallet-refund-invoice-ui-tests.json` 通过 `verify-tests`（`ok: true, checked: 1, mismatches: []`），单测 **11/11 全部通过**，`apps/admin` `tsc --noEmit` 退出码 `0`。

## 评审发现（Findings）

- **阻断项**: 无。
- **非阻断观察项**: 无。
