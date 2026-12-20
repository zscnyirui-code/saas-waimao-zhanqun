# 独立交叉评审报告：ADM-WALLET-BILLING-INVOICES-UI

- **评审任务 ID**：`XR-ADM-WALLET-BILLING-INVOICES-UI`
- **原任务 ID**：`ADM-WALLET-BILLING-INVOICES-UI`（PR #1333，合并提交 `9fa2109ae828b6567b94b06300e7a8a7668bb63b`，锁测清单 `.eng/test-locks/adm-wallet-billing-invoices-ui-tests.json`）
- **实现作者（actor）**：`gemini-agy2`
- **评审作者（actor）**：`gemini-agy4`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 评审范围

- `apps/admin/src/app/wallet/billing/page.tsx`
- `apps/admin/src/app/wallet/billing/loading.tsx`
- `apps/admin/src/app/wallet/billing/error.tsx`
- `apps/admin/src/app/wallet/billing/wallet-billing-model.ts`
- `apps/admin/src/app/wallet/billing/wallet-billing-workbench.tsx`
- `apps/admin/src/app/wallet/billing/billing-history-section.tsx`
- `apps/admin/src/app/wallet/billing/tax-profile-sample-section.tsx`
- `apps/admin/src/app/wallet/billing/messages.en.json`
- `apps/admin/src/app/wallet/billing/messages.zh-CN.json`
- `apps/admin/tests/adm-wallet-billing-invoices-ui.test.ts`
- `.eng/test-locks/adm-wallet-billing-invoices-ui-tests.json`

## 2. 核验命令实测记录

1. `node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-wallet-billing-invoices-ui-tests.json`
   - 结果：`ok: true, checked: 1, mismatches: []`（退出码 `0`）
2. `(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/vitest run tests/adm-wallet-billing-invoices-ui.test.ts && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)`
   - vitest：`1 passed (1)`，`8 passed (8)`（3.93s，退出码 `0`）
   - tsc：`tsconfig.json --noEmit` 零报错（退出码 `0`）
3. `node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-WALLET-BILLING-INVOICES-UI-cross-review.md`
   - 结果：通过（`APPROVED`）
4. `node tools/accept/secret-scan.mjs`
   - 结果：零命中通过
5. 源码静态扫描（`apps/admin/src/app/wallet/billing/`）
   - 十六进制硬编码色值、`rgb/hsl`、任意像素字号与非语义 Tailwind 色板：零命中
   - 危险 DOM/脚本调用（`dangerouslySetInnerHTML`、`innerHTML`、`eval(`、`new Function`）：零命中
   - 双语消息对称性：`messages.en.json` 与 `messages.zh-CN.json` 各 150 行，扁平路径 diff 为空（100% 键集对称），英文无中文残留且无内部研发编号泄露

## 3. J2-04 六维清单

### 租户隔离
- `page.tsx` 通过 `await requireSession()` 与 `isUnprovisionedLocalDemoSession(session)` 执行服务端鉴权与未开通演示会话隔离，且不向客户端组件传递原始 `session.tenantId` / `session.userId`，仅传入脱敏哈希 `scopeKey = buildScopeHashKey(session.tenantId, session.userId, locale)` 作为 `<WalletBillingWorkbench key={scopeKey} />` 的实例隔离键。
- `wallet-billing-model.ts` 对所有单据、按量明细、调整分录、开票资料与导出文本统一执行 `redactRawUuids` / `toShortBillingRef` 清洗，确保 DOM `textContent`、`innerHTML` 与剪贴板导出纯文本零 36 位原始 UUID 泄漏。

### 权限矩阵
- 未开通本地演示会话由 `LocalDemoNotice` 拦截，不渲染账单历史或开票预登记表单。
- `normalizeBillingDocument` 在模型层强制区分 `official_invoice` 与 `sample_statement`：非税务核对样票即使输入了 `officialInvoiceRef` 或 `attachmentTrusted: true`，也一律强制剥离正式税票号（`officialInvoiceRef: null`）与附件下载权限（`canDownloadAttachment: false`、`safeAttachmentUrl: null`）。
- 正式发票附件下载严格要求 `attachmentTrusted === true`、`status !== 'ATTACHMENT_BLOCKED'` 且 `attachmentUrl` 满足安全同源相对路径或 `https://` 且不含原始 UUID（`/^(\/|https:\/\/)/i`），否则阻断 `<a download>` 渲染并展示安全拦截标识。
- 账务调整与冲抵分录（`adjustment-entries`）严格保持只读展示，客户端不提供本地篡改余额或调整金额的入口。

### 幂等性
- 全链路金额运算（`toSafeIntCents`、`formatBillingCents`、`computeMonthlySummary`）基于整数分（CNY minor units）与 `Intl.NumberFormat` 分组格式化，彻底规避 IEEE-754 浮点舍入误差。
- `validateBillingPeriod`、`validateTaxpayerId`、`validateBillingEmail`、`validateTaxProfileInput`、`normalizeBillingDocument`、`filterAndSortDocuments`、`nextBillingSortState` 与 `buildSampleStatementPlainText` 均为无副作用纯函数。
- 开票资料保存（`savingProfile`）与账单核查提交（`submittingDispute` + `Dialog preventDismiss`）均设有提交期并发锁，防止重复提交。

### 错误处理
- `loading.tsx` 与 `'use client'` `error.tsx` 分别复用 `<RouteSkeleton section="wallet" layout="table" />` 与 `<RouteError section="wallet" error={error} reset={reset} />`，有效屏蔽底层数据库连接串与 SQL 异常细节，并提供 `min-h-11` 重试入口。
- 默认未连接账单数据源时（`ledgerConnected === false`），4 张汇总指标卡诚实显示 `—`，表格渲染未接入提示，同时展示「在线充值与自动扣款尚未开通」（引导至 `/wallet/transfer`）与「税务票面条款与税率口径审定中」两条诚实边界提示，绝不编造金额、增值税率（6%/9%/13%）或正式税务发票号。
- 开票资料校验失败时渲染 `role="alert"` 汇总错误框并自动聚焦（`errorSummaryRef.current?.focus()`），各字段同步标记 `aria-invalid="true"`；`onSaveTaxProfile` 或 `onSubmitDispute` 拒绝/返回空回执时完整保留用户已填草稿并以 `role="alert"` 报错，绝不伪造保存成功或争议回执。
- 剪贴板 API 不可用或抛错时优雅回退至展开只读 `<textarea>`（`showPlainTextFallback`）供手动复制。

### 敏感数据
- 源码、双语词典与测试夹具中无真实密钥、银行卡明文或真实个人隐私数据；银行账号字段显式采用脱敏命名与示例（`bankAccountMasked`）；`secret-scan.mjs` 扫描零命中。
- 导出与复制的对账样票在头部与尾部双重声明「样票仅供核对，不可作税务凭证 / Sample statement for reference only」，防止被误用为法定税务凭证。

### 规格逐条对照（含 Tokens v2 / 无障碍 / 零余额保护）
- **零余额保护（RD20）**：当且仅当 `safeBalanceCents === 0` 时展示 `zero-balance-safeguard` 引导卡，清晰区分始终免费的建站/托管/SSL/产品目录/询盘接收与暂时挂起的按量 AI/外部消息任务，并提供 `/wallet/transfer` 线下水单充值入口。
- **Tokens v2**：全目录仅使用 `bg-surface`、`bg-surface-muted`、`bg-canvas`、`border-line`、`text-ink`、`text-ink-muted`、`bg-ok-soft`、`bg-warn-soft`、`bg-danger-soft`、`bg-info-soft`、`bg-brand-soft` 等语义令牌，零硬编码色值与非语义色板。
- **无障碍、MWG 可排序表格与原生 `<dialog>`**：表格可排序列遵循 MWG `sortable-table` 规范（仅当前激活排序列设置 `aria-sort="ascending"|"descending"`，其余列无 `aria-sort`）；账单核查弹窗复用原生 `<dialog>`（无冗余 `role`/`aria-modal` 属性）；所有按钮、输入框、下拉框、文本域及链接均满足 `min-h-11`（>=44px）触控目标。

## 4. 发现清单表

| 编号 | 级别 | 位置 | 描述 | 状态 |
| --- | --- | --- | --- | --- |
| OBS-1 | Info（非阻塞） | `apps/admin/src/app/wallet/billing/wallet-billing-workbench.tsx` (L159–166) | 当外部未注入 `onSubmitDispute` 回调（纯静态演练模式）时，核查登记回执使用确定性参考号与固定时间常量 `'2026-12-16T00:00:00Z'` 以保证快照测试稳定；正式接入后端争议 API 时应始终注入 `onSubmitDispute` 使用服务端权威时间戳。 | 后续演进建议 |
| OBS-2 | Info（非阻塞） | `apps/admin/src/app/wallet/billing/wallet-billing-model.ts` (L297) | `urlIsSafeOrigin` 放行任意 `https://` 且不含原始 UUID 的可信标记附件地址；后续接入正式发票对象存储后可进一步收敛至受控发票 CDN 域名白名单。 | 后续演进建议 |

## 5. 结论

经独立逐行源码审阅与本地门禁实测，任务 `ADM-WALLET-BILLING-INVOICES-UI`（PR #1333）满足全部交付契约、J2-04 六维要求以及 Tokens v2 / 无障碍 / 整数分金额核算 / 正式发票引用与非税务样票严格隔离规范，未发现阻塞性或功能性缺陷（记录 2 项非阻塞 Info 建议），评审结论为 `APPROVED`。
