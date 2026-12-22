# 独立交叉评审报告：OPS-APPEAL-REVIEW-WORKBENCH

- **实现作者**: `gemini-agy2`
- **评审作者**: `gemini:agy4`
- **目标任务**: `OPS-APPEAL-REVIEW-WORKBENCH`（模块 `I2` / 优先级 `P1`）
- **目标 PR / 合并提交**: PR #1303 / `e679f824`（`2026-12-15T17:48:25Z`，分支 `agent/agy2-ops-appeal-review-workbench`）
- **评审结论**: `APPROVED`
- **评审日期**: 2026-12-22

## 1. 租户隔离

- `apps/ops/src/components/appeals/appeal-review-workbench.tsx` 挂载于运营台 `[section]/page.tsx` 的 `appeals` 扩展路由，受限证据正文访问严格经 `evaluateEvidenceBodyAccess` 校验有效 JIT 授权（`evidenceJitGrants`），并通过 `buildTenantEvidenceJitHref` 引导按租户最小权限申请。

## 2. 权限矩阵

- 工作台通过 `canReviewerDecideAppeal` 强制执行原处置人回避拦截，禁止原违规处置人复核同一申诉案件；裁决提交校验复核说明（`isValidAppealReviewNote`）与 TOTP 验证码（`isValidAppealTotpCode`），并通过原生 `<dialog>` 二次确认模态框（`showModal()`/`close()`，严格遵循 MWG 无障碍回焦与 `min-h-11` 触控规范）防止误操作。

## 3. 幂等性

- 申诉案件状态机覆盖 `PENDING_REVIEW`、`UPHELD_FINAL`、`OVERTURNED_RESTORING`、`OVERTURNED_RESTORED` 与 `OVERTURNED_RESTORE_PARTIAL_FAILED` 五态；站点恢复部分失败时仅针对 `getFailedRestoreStepKeys` 返回的失败步骤通过 `retryFailedRestoreSteps` 执行定向重试，避免重复执行已完成步骤。

## 4. 错误处理

- 工作台显式支持 `viewState`（`loading` / `empty` / `error`）与 `onRetryLoad` 重试回调，恢复部分失败态提供清晰分步回执与定向重试按钮，无内部错误堆栈泄露。
- 静态扫描 `apps/ops/src/components/appeals/` 全部 2 个 `.ts`/`.tsx` 文件，危险 DOM 调用命中 `0`、硬编码 `#hex` 色值命中 `0`，完整遵循 Tokens v2 规范。

## 5. 敏感数据

- 未授权状态下隐藏受限证据正文，未向客户端透传原始密钥或未脱敏凭据；全仓密钥扫描 0 处疑似密钥泄露。

## 6. 规格逐条对照

- 交付物完整覆盖 `apps/ops/src/components/appeals/{appeal-review-model.ts,appeal-review-workbench.tsx,messages.en.json,messages.zh-CN.json}` 及 `apps/ops/src/app/[section]/page.tsx` 挂载。
- 中英文 `messages.*.json` 键值 **111/111 完全对称**；锁测清单 `.eng/test-locks/ops-appeal-review-workbench-tests.json` 通过 `verify-tests`（`ok: true, checked: 1, mismatches: []`），`apps/ops` 单测 **6/6 全部通过**，`tsc -p tsconfig.json --noEmit` 退出码 `0`。

## 评审发现（Findings）

- **阻断项**: 无。
- **非阻断观察项**: 无。
