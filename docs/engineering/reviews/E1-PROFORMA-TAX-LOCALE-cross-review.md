# 独立交叉评审报告：E1-PROFORMA-TAX-LOCALE

- **评审任务 ID**：`XR-E1-PROFORMA-TAX-LOCALE`
- **原任务 ID**：`E1-PROFORMA-TAX-LOCALE`（锁测清单 `.eng/test-locks/E1-PROFORMA-TAX-LOCALE-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅形式发票（Proforma Invoice）贸易术语税费责任提示的中英本地化映射与自定义条款原样保留实现及锁定验收测试：
- `packages/transactional-docs/tests/e1-proforma-tax-locale.test.ts`
- `.eng/test-locks/E1-PROFORMA-TAX-LOCALE-tests.json`
- `packages/transactional-docs/src/proforma.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/E1-PROFORMA-TAX-LOCALE-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --dir packages/transactional-docs exec vitest run tests/e1-proforma-tax-locale.test.ts` → `1 passed (1)`、`7 passed (7)`（29ms）

## 2. 六维必查项核验

### 租户隔离
草稿创建与单据渲染均在单租户上下文（`TenantContext`）及离线内存实例中完成，不调用外部支付适配器或跨租户共享状态；渲染前后报价快照序列化字节完全一致（零原地修改）。

### 权限矩阵
草稿报价（`DRAFT`）在 `en` 与 `zh-CN` 两种语种下均严格保持 `DRAFT_NOT_VALID_FOR_PAYMENT`，未审批前始终阻断付款凭证展示。

### 幂等性
`DEFAULT_TAX_HINTS` 精确覆盖 `EXW`、`FOB`、`CIF`、`DAP`、`DDP`（及 `FCA`/`CPT`/`CIP`/`DPU`/`FAS`/`CFR`）全部默认中文原文；仅当 `locale === 'en'` 且 `quote.taxResponsibilityHint === defaultHint.source` 完全相等时替换为标准英文条款（无汉字残留，明确买卖双方进出口清关/运费/保险/风险与平台不代算进口税费责任）；`zh-CN` 原样保留默认中文，且 HTML 与纯文本在双语下严格一致、SHA-256 哈希可复现。

### 错误处理
对尾部多空格的近似默认文本、跨术语错配文本以及商户自定义条款均不做模糊改写，避免误覆盖具有法律效力的自定义贸易约定。

### 敏感数据
草稿态下 HTML 与纯文本均严格隐藏收款账号（`DEMO-ONLY-****-TEST`）与防伪核验链接（`verificationUrl`）；所有自定义条款中的 `&`、`<`、`>` 等特殊字符均经 `escapeHtml` 安全转义，防止 XSS 注入。

### 规格逐条对照
逐条核对 E1-05 / E1-11 五类核心贸易术语（`EXW`/`FOB`/`CIF`/`DAP`/`DDP`）英文责任声明完整性、中文默认提示原样保留、近似/自定义条款不误覆盖、HTML 安全转义及草稿收款信息隐匿全部要求，7 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
