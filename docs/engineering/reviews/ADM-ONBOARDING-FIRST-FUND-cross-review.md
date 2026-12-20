# 独立交叉评审报告：ADM-ONBOARDING-FIRST-FUND

- **评审任务 ID**：`XR-ADM-ONBOARDING-FIRST-FUND`
- **原任务 ID**：`ADM-ONBOARDING-FIRST-FUND`（P1，PR `#1350`，合并提交 `40c748ba`）
- **实现作者（actor）**：`gemini-agy2`
- **评审作者（actor）**：`gemini-agy4`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 评审范围

已完整审阅以下实现、文案与锁定测试文件：
- `apps/admin/src/app/onboarding/first-fund/page.tsx`
- `apps/admin/src/app/onboarding/first-fund/loading.tsx`
- `apps/admin/src/app/onboarding/first-fund/error.tsx`
- `apps/admin/src/app/onboarding/first-fund/first-fund-model.ts`
- `apps/admin/src/app/onboarding/first-fund/first-fund-workbench.tsx`
- `apps/admin/src/app/onboarding/first-fund/estimate-balance-card.tsx`
- `apps/admin/src/app/onboarding/first-fund/currency-lock-card.tsx`
- `apps/admin/src/app/onboarding/first-fund/bank-transfer-card.tsx`
- `apps/admin/src/app/onboarding/first-fund/messages.zh-CN.json`、`apps/admin/src/app/onboarding/first-fund/messages.en.json`
- `apps/admin/tests/adm-onboarding-first-fund.test.ts` 与 `.eng/test-locks/adm-onboarding-first-fund-tests.json`

## 2. J2-04 六维清单核验

| 维度 | 核验结论 | 证据与要点 |
| --- | --- | --- |
| 租户隔离 | 通过 | `page.tsx` 声明 `export const dynamic = 'force-dynamic'`，首行执行 `enforceFirstFundSession()`（调用 `requireSession()`，未登录重定向 `/login`）与 `isUnprovisionedLocalDemoSession(session)`；未开通本地演示会话渲染 `<LocalDemoNotice />`。全部 `fetch` 均使用 `mode: 'same-origin'`、`cache: 'no-store'`，无客户端可控租户参数。 |
| 权限矩阵 | 通过 | 路由受服务端 `requireSession()` 保护，无绕过路径。当前前端工作台未单独渲染财务写角色无权态（`401`/`403` 归入通用错误态），后端鉴权仍为权威防线，已作为非阻塞建议 `F-01` 记录。 |
| 幂等性 | 通过 | `estimateSeqRef`、`walletSeqRef` 配合 `AbortController` 消除并发请求乱序覆盖；提交处理函数 `handleSubmitTransfer` 设有 `if (submitting) return` 防重入锁，提交期间按钮置为 `disabled` 并标注 `aria-busy="true"`。真实后端写接口联调时建议补充 `Idempotency-Key` 请求头（见 `F-02`）。 |
| 错误处理 | 通过 | `loading.tsx`（`aria-busy="true"`、`<progress>`、骨架屏遵循 `motion-reduce:animate-none`）与 `'use client' error.tsx`（`role="alert"`、`sanitizeDigest` 白名单校验、不泄漏堆栈）完整。预估卡与钱包余额卡故障相互隔离，支持单卡重试；`404`/`501` 诚实降级为未接通网关零余额基线，`422` 进入 `evidence_insufficient`，`409` 展示冲突提示；表单使用 `noValidate`、`aria-invalid`、`aria-describedby` 与错误摘要聚焦。 |
| 敏感数据 | 通过 | `redactUuidText` 使用确定性 FNV-1a 短哈希对任意 36 位 UUID 进行全量脱敏（`REF-`/`TXN-`/`ORG-`/`SLIP-`/`RCP-`/`ACCT-`/`BANK-`/`MASK-`/`MEMO-`/`TIM-`），DOM 零原始 UUID 泄漏。`secret-scan.mjs` 扫描无疑似密钥；源码零硬编码 hex/rgb/hsl 色值、零 `dangerouslySetInnerHTML`、零 `parseFloat`/`toFixed`；中英双语键集对称（126/126），`messages.en.json` 零中文残留。 |
| 规格逐条对照 | 通过 | 10 个路由文件与 1 份锁定测试齐全；`first-fund-model.ts` 为纯 RSC 安全模型（无 `'use client'`），全程使用 `BigInt` 整数最小货币单位并复用 `@platform/core` 的 `WALLET_CURRENCIES` / `currencyExponent` / `isWalletCurrency`；`pruneTopupChannels` 落地 B-007 诚实通道裁剪；`applyPendingTransferToWallet` 确保 `pending_review` 态零虚增可用余额；币种选择器采用 `<fieldset>`/`<legend>` + 可见 radio + `<ConfirmDialog>`（含 `returnFocusRef`）；交互控件满足 `min-h-11`（≥44px）与 Tokens v2 语义变量。 |

## 3. 发现清单表

| 编号 | 级别 | 位置 | 说明与建议 | 是否阻塞 |
| --- | --- | --- | --- | --- |
| F-01 | LOW | `apps/admin/src/app/onboarding/first-fund/page.tsx:28`、`first-fund-workbench.tsx:186,375` | 未向客户端透传服务端角色字段，且 `401`/`403` 与通用网络错误合并展示。后续联调真实财务鉴权接口时，建议区分无权态提示；后端鉴权仍为权威防线。 | 否 |
| F-02 | LOW | `apps/admin/src/app/onboarding/first-fund/first-fund-workbench.tsx:308` | `POST /api/wallet/transfers` 写请求尚未附带 `Idempotency-Key` 请求头。待真实后端写端点挂载时，建议按提交意图生成并透传幂等键以防网络重试导致重复单据。 | 否 |
| F-03 | LOW | `apps/admin/src/app/onboarding/first-fund/first-fund-workbench.tsx:338` | `POST /api/wallet/transfers` 返回 `404`/`501` 时本地进入 `pending_review`（可用余额保持原值未虚增），建议联调上线后确保仅在服务端持久化回执返回后展示正式待核对单据编号，避免本地临时单号误导用户。 | 否 |

## 4. 核验命令实测记录

- `node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-onboarding-first-fund-tests.json` → `{"ok": true, "checked": 1, "mismatches": []}`（退出码 `0`）
- `(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/vitest run tests/adm-onboarding-first-fund.test.ts)` → `1 passed (1)`, `13 passed (13)`（退出码 `0`）
- `(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)` → 无错误输出（退出码 `0`）
- `node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-ONBOARDING-FIRST-FUND-cross-review.md` → `{"ok": true, "implementer": "gemini-agy2", "reviewer": "gemini-agy4", "verdict": "APPROVED", "problems": []}`（退出码 `0`）
- `node tools/accept/secret-scan.mjs` → `密钥扫描：扫了 6150 个文件，0 处疑似密钥`（退出码 `0`）
