# 独立交叉评审报告：ADM-PAYMENTS-LIST-DRAWER-UI

- **实现作者**: `gemini-agy2`
- **评审作者**: `gemini:agy4`
- **目标任务**: `ADM-PAYMENTS-LIST-DRAWER-UI`（模块 `E3` / 优先级 `P0`）
- **目标 PR / 合并提交**: PR #1288 / `29e1b16e`（`2026-12-15T13:00:21Z`，分支 `agent/agy2-adm-payments-list-drawer-ui`）
- **评审结论**: `APPROVED`
- **评审日期**: 2026-12-21

## 1. 租户隔离

- `apps/admin/src/app/payments/page.tsx` 通过 `requireSession()` 与 `isUnprovisionedLocalDemoSession(session)` 守卫会话，并在校验 `isValidUuid(session.tenantId) && isValidUuid(session.userId)` 后经 `listMerchantQuotesAndPayments(await getDb(), session)` 读取当前租户的报价与收款请求快照。
- 本地演示会话或未配置数据库时回退至空快照与 `LocalDemoNotice`，绝不跨租户读取或伪造收款流水。

## 2. 权限矩阵

- 收款请求列表、状态筛选、新建收款单弹窗（`payment-create-dialog.tsx`）及详情抽屉（`payment-detail-drawer.tsx`）均运行于受 `requireSession()` 保护的商户后台路由内，状态徽章与操作按钮严格受当前收款单状态与收款通道配置约束。

## 3. 幂等性

- 新建收款请求与状态流转交互遵循受控提交态防重机制，防止连续点击触发重复收款单或重复状态提交。

## 4. 错误处理

- 路由配备独立 `loading.tsx` 与 `error.tsx` 边界，数据库读取异常时安全降级为 `initialSnapshot = undefined` 并由工作台呈现可重试态，无内部堆栈或敏感信息泄露。
- 静态扫描全部 9 个相关 `.ts`/`.tsx` 文件，危险 DOM 调用命中 `0`、硬编码 `#hex` 色值命中 `0`，完整遵循 Tokens v2 规范。

## 5. 敏感数据

- 未向客户端透传原始支付密钥或数据库凭证；密钥扫描全仓 0 处疑似密钥泄露。

## 6. 规格逐条对照

- 交付物完整覆盖 `apps/admin/src/app/payments/{page.tsx,loading.tsx,error.tsx}` 与 `apps/admin/src/components/sales/{payment-create-dialog.tsx,payment-detail-drawer.tsx,payment-messages.ts,payment-model.ts,payment-requests-workbench.tsx,payment-status-badge.tsx}`。
- 锁测清单 `.eng/test-locks/adm-payments-list-drawer-ui-tests.json` 通过 `verify-tests`（`ok: true, checked: 1, mismatches: []`），`apps/admin` 单测 **7/7 全部通过**，`tsc -p tsconfig.json --noEmit` 退出码 `0`。

## 评审发现（Findings）

- **阻断项**: 无。
- **非阻断观察项**: 无。
