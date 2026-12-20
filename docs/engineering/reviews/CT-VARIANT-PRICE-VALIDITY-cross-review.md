# 独立交叉评审报告：CT-VARIANT-PRICE-VALIDITY

- **评审任务 ID**：`XR-CT-VARIANT-PRICE-VALIDITY`
- **原任务 ID**：`CT-VARIANT-PRICE-VALIDITY`（P1，PR #1357，合并提交 `ac39cbad`，锁测清单 `.eng/test-locks/ct-variant-price-validity-tests.json`）
- **实现作者（actor）**：`gemini-agy2`
- **评审作者（actor）**：`gemini-agy4`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实测记录

已完整审阅 `apps/admin/src/app/products/variants/` 下全部实现文件、双语字典与锁定验收测试：
- `apps/admin/src/app/products/variants/page.tsx`
- `apps/admin/src/app/products/variants/loading.tsx`
- `apps/admin/src/app/products/variants/error.tsx`
- `apps/admin/src/app/products/variants/variant-price-validity-model.ts`
- `apps/admin/src/app/products/variants/variant-specs-table.tsx`
- `apps/admin/src/app/products/variants/variant-price-validity-panel.tsx`
- `apps/admin/src/app/products/variants/variant-workbench.tsx`
- `apps/admin/src/app/products/variants/messages.zh-CN.json` / `messages.en.json`
- `apps/admin/tests/ct-variant-price-validity.test.ts` 与 `.eng/test-locks/ct-variant-price-validity-tests.json`

核验命令实测记录：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/ct-variant-price-validity-tests.json` → `{"ok": true, "checked": 1, "mismatches": []}`
- `(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/vitest run tests/ct-variant-price-validity.test.ts && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)` → `Test Files 1 passed (1)`、`Tests 10 passed (10)`、`tsc --noEmit` 退出码 `0`（复用同提交 `f87bd677` 主仓依赖）
- `node tools/eng/collab.mjs verify-review docs/engineering/reviews/CT-VARIANT-PRICE-VALIDITY-cross-review.md` → 本次提交前实跑通过
- `node tools/accept/secret-scan.mjs` → 本次提交前实跑通过

## 2. J2-04 六维必查项核验

### 租户隔离
`page.tsx` 强制执行 `requireSession()` 与 `isUnprovisionedLocalDemoSession(session)` 守卫；未开通本地演示会话渲染 `<LocalDemoNotice />`，与正式租户隔离。`buildVariantWorkspaceContext()` 对 `session.tenantId` 与 `session.userId` 执行短哈希脱敏（`WSP-`/`ACT-` 前缀），原始 36 位 UUID 仅保留于客户端请求 URL 闭包中，绝不输出至 DOM 属性或文本。所有真实后台 API 请求均携带 `cache: 'no-store'`。

### 权限矩阵
路由入口通过 `requireSession()` 鉴权。`variant-workbench.tsx` 明确区分 HTTP `401`（跳转 `/login`）与 `403`（`role="alert"` 拒绝提示且不提供绕过重试）。型号公开上架受 `evaluateVariantPublishGate()` 严格门禁约束：缺来源（`MISSING`）、必填行业包参数为空或零规格型号均阻断公开上架（`disabled`）。

### 幂等性
游标翻页 `handleLoadMoreLiveVariants()` 受 `liveLoadingMore` 锁保护并基于 `variantRef` 去重追加，避免重复点击造成重复型号项。价格保存提交期间按钮禁用（`saveFeedback === 'saving'`）。将任一规格改回 `MISSING` 时，会确定性地自动撤回 `publicListed: false`。纯领域模型函数（`evaluateVariantPublishGate`、`evaluatePriceValidity`、`buildBuyerStorefrontProjection`、`redactRawUuid`）均为无副作用确定性实现。

### 错误处理
`loading.tsx` 提供 `aria-busy="true"`、`<progress>` 与 `motion-reduce:animate-none` 骨架屏；`error.tsx` 为 `'use client'` 错误边界，使用 `role="alert"` 并通过 `SAFE_DIGEST_RE` 清洗错误摘要，零堆栈/敏感消息泄漏，重试与返回链接均满足 `min-h-11`。`variant-workbench.tsx` 对 `401`/`403`/`404`/`501`/网络与 `503` 异常提供诚实降级或重试按钮。价格有效期表单启用 `noValidate`，配合严格公历/闰年日期校验与整数最小货币单位解析，拦截 `0`/`0.00`/非法日期并同步 `aria-invalid="true"`、`aria-describedby` 与首错聚焦。

### 敏感数据
全 DOM 零 36 位 UUID 泄漏；内部成本（`internalCostMinor`）与内部底价（`internalFloorMinor`）从未出现在 `evaluatePriceValidity()` / `buildBuyerStorefrontProjection()` 返回值或面板渲染中。到期当日及过期价格（`daysRemaining <= 0`）自动降级为 `EXPIRED_AUTO_RFQ`（`effectivePublicMode: 'RFQ'`、`publicPriceText: null`、`emittedJsonLdOffer: false`），绝不输出过期旧价或伪造 `0.00`。

### 规格逐条对照
目录 9 个必需文件齐全，`variant-price-validity-model.ts` 无 `'use client'`（RSC 安全）。4 套跨品类行业包示例（`lighting` T3 / `appliance` AF2 / `industrial_hardware` PL66 / `home_outdoor` W8）、单行 `role="tablist"` 方向键/`Home`/`End` 键盘导航（`role="tab"` 无 `aria-controls`）、`CATALOG`/`DRAFT` 视图切换、桌面语义化 `<table>`（`caption`、`th[scope="col"]`、`th[scope="row"]`）与移动端卡片双形态、价格 7 天临期提醒与过期转 RFQ、以及 `PATCH .../pricing` 501 诚实降级均已通过锁定测试逐条验证。

## 3. Tokens v2 与无障碍规范核查

- **Tokens v2**：零硬编码 hex/rgb/hsl 色值，零原始 Tailwind 色板类，零 `100vw` / `w-screen`，统一使用语义令牌（`bg-surface`、`border-line`、`text-ink`、`bg-brand-soft`、`bg-warn-soft`、`bg-success-soft`、`bg-danger-soft` 等）。
- **无障碍（MWG）**：全部交互按钮、下拉框、文本输入框与单选标签均包含 `min-h-11`（`>=44px`）；无 `<ul>` 包裹 checkbox/radio；中英文双语字典键集 100% 对称、英文零中文残留、零内部代号泄漏。

## 4. 发现清单表

| 编号 | 严重度 | 位置 | 问题描述 | 是否阻塞 |
| --- | --- | --- | --- | --- |
| OBS-01 | P3（建议） | `apps/admin/src/app/products/variants/variant-workbench.tsx:156,203` | 真实商品首次加载时默认回退 `tiers: [{ minQty: 100, unitPriceMinor: 5000 }]` 配合 `validUntil: null`，因 `validUntil` 为空仍安全评估为 `UNSET_VALIDITY` / `RFQ` 且不会对外展示公开价，建议后续接入真实价格读接口后移除占位金额默认值。 | 否 |
| OBS-02 | P3（建议） | `apps/admin/src/app/products/variants/variant-price-validity-panel.tsx:91` | `useEffect` 仅监听 `contextKey` 并附带 `biome-ignore` 注释，用于避免同步期间覆盖用户草稿，属有意设计；后续如支持同一商品多端协作刷新，可增加显式“放弃草稿并刷新”提示。 | 否 |

## 5. 结论

未发现阻塞性缺陷或安全漏洞，所有锁定测试与本地门禁均通过，评审结论为 `APPROVED`。
