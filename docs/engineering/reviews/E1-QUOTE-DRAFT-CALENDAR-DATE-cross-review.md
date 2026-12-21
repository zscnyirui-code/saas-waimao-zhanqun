# 独立交叉评审报告：E1-QUOTE-DRAFT-CALENDAR-DATE

- **评审任务 ID**：`XR-E1-QUOTE-DRAFT-CALENDAR-DATE`
- **原任务 ID**：`E1-QUOTE-DRAFT-CALENDAR-DATE`（锁测清单 `.eng/test-locks/E1-QUOTE-DRAFT-CALENDAR-DATE-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅商户报价单草稿创建（`createQuoteDraft`）在提交时区下的真实公历日校验、闰日保真与严格未来时刻判定实现及锁定验收测试：
- `packages/trade-payments/tests/e1-quote-draft-calendar-date.test.ts`
- `.eng/test-locks/E1-QUOTE-DRAFT-CALENDAR-DATE-tests.json`
- `packages/trade-payments/src/payout-and-quotes.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/E1-QUOTE-DRAFT-CALENDAR-DATE-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --dir packages/trade-payments exec vitest run tests/e1-quote-draft-calendar-date.test.ts` → `1 passed (1)`、`6 passed (6)`（19ms）

## 2. 六维必查项核验

### 租户隔离
草稿创建与报价序号生成器（`quoteSequenceByTenantYear`）均以 `tenantId` 严格分片隔离，测试全程在本地沙箱适配器与单租户内存存储中运行，不触及跨租户数据或外部支付通道。

### 权限矩阵
草稿创建严格要求授权商户角色（`OWNER`）及已锁定收款账户（`ACTIVE_LOCKED`），新创建草稿默认 `status: 'DRAFT'`、`approvedByUserId: null`、`version: 1`，严禁越权自动审批或发送。

### 幂等性
合法闰日时间戳（`2032-02-29T00:30:00.123+08:00` 与 `2032-02-29T23:30:00.007-07:00`）即使换算到 UTC 落入其他日期，仍原样保留提交文本 `validUntilIso`；跨时区时刻比较精准到毫秒（早于或等于当前时刻拒绝，晚 1ms 放行）。

### 错误处理
对不存在的公历日期（`2031-02-29` 在 UTC 与 `+08:00`、`2031-04-31` 在 `-07:00`）以及非未来时刻统一在分配编号和写库之前抛出 `AppError('validation_failed')`，确保 `quotesById`、`quoteSequenceByTenantYear` 与 `audit` 完全零变更，后续合法重试正常顺接编号（如 `QT-2031-0002`）。

### 敏感数据
校验与快照断言均不向日志或错误消息暴露签名查看链接及收款凭据，仅保留受控业务字段。

### 规格逐条对照
逐条核对 E1-01 提交时区真实公历日校验、拒绝无效日期不耗编号不记审计、闰日跨 UTC 边界原文保留、精确毫秒未来时刻比较全部要求，6 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
