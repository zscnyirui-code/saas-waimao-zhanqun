# 独立交叉评审报告：ADM-AI-CONSENT-AUTHORITATIVE-RECEIPT

- **评审任务 ID**：`XR-ADM-AI-CONSENT-AUTHORITATIVE-RECEIPT`
- **原任务 ID**：`ADM-AI-CONSENT-AUTHORITATIVE-RECEIPT`（合入 PR `#1337`，合并提交 `bc80d4dc`，实现提交 `ae8d15f7`）
- **实现作者（actor）**：`gemini-agy2`
- **评审作者（actor）**：`gemini-agy4`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与核验命令实测记录

已完整审阅 `git show bc80d4dc` 变动及 `/settings/ai/consent` 目录下相关实现与锁定测试：
- `apps/admin/src/app/settings/ai/consent/ai-consent-model.ts`
- `apps/admin/src/app/settings/ai/consent/ai-consent-workbench.tsx`
- `apps/admin/src/app/settings/ai/consent/consent-reader-card.tsx`
- `apps/admin/src/app/settings/ai/consent/messages.zh-CN.json`、`apps/admin/src/app/settings/ai/consent/messages.en.json`
- `apps/admin/src/app/settings/ai/consent/page.tsx`
- `apps/admin/tests/adm-ai-consent-authoritative-receipt.test.ts` 与 `.eng/test-locks/adm-ai-consent-authoritative-receipt-tests.json`

本地门禁实测记录：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-ai-consent-authoritative-receipt-tests.json` → `{"ok": true, "checked": 1, "mismatches": []}`（exit 0）
- `(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/vitest run tests/adm-ai-consent-authoritative-receipt.test.ts && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)` → `Test Files 1 passed (1)`、`Tests 5 passed (5)`（Duration 4.74s），`tsc --noEmit` 零报错（exit 0）

## 2. J2-04 六维清单核验

| 维度 | 结论 | 核验摘要 |
| --- | --- | --- |
| 租户隔离 | 通过 | `page.tsx` 声明 `export const dynamic = 'force-dynamic'` 并通过 `requireSession()` 提取当前会话 `tenantId` / `userId` 构建默认快照，不向客户端透传原始 UUID；所有远端请求固定调用当前商户上下文的 `/api/merchant/consents/ai-processing` 与 `/api/merchant/consents/ai-processing/withdraw`，无客户端可篡改租户参数。 |
| 权限矩阵 | 通过 | 完整保留 `isOwner` 所有者门禁与 `StepUpDialog` 二次验证（`totpCode`）；`handleConfirmWithdraw` 显式校验 `snapshot.isOwner && snapshot.status === 'SIGNED'`；非所有者仅呈现只读视图。 |
| 幂等性 | 通过 | `applyAuthoritativeSignedConsent` 严格校验 `version === prev.currentVersion`、非空服务端 `receiptCode` 与真实日历范围 ISO-8601 `signedAt`（`isValidConsentTimestamp`）；`applyAuthoritativeWithdrawnConsent` 严格校验 `status === 'REVOKED'` 与有效 `withdrawnAt`；未确认响应一律返回 `null` 并保留原状态，无客户端乐观写入或重复伪造。 |
| 错误处理 | 通过 | 已移除对 `res.status === 404` 的放行与客户端 `new Date()` / `shortDeterministicHash` 回执伪造逻辑；网络抛错、404/5xx、非 JSON（含 HTML/XML 或非对象 JSON）、版本不符、缺失回执号或非法时间戳时，一律保留原状态并展示双语未确认告警（`signUnconfirmed` / `withdrawUnconfirmed`）。`consent-reader-card.tsx` 通过 `modalOpen` 将弹窗打开时的页面级 `actionError` 的 `role` 切换为 `note`，避免与弹窗错误播报冲突。 |
| 敏感数据 | 通过 | `redactRawUuid` 对 `receiptCode`、`version`、`signerDisplayName`、`formattedSignedAt`、`formattedWithdrawnAt` 执行 36 位原始 UUID 脱敏，DOM 零原始 UUID 泄漏；`page.tsx` 绝不下发原始 `session.tenantId` / `session.userId`。 |
| 规格逐条对照 | 通过 | 符合权威回执合规要求与 B-010 法务未定稿门禁（默认 `legalTemplateFinalized: false`）；遵循 Tokens v2 语义类（`border-danger/30`、`bg-danger-soft`、`text-danger`、`text-ink`、`rounded-[var(--radius-control)]`）；中英文案 `messages.zh-CN.json` / `messages.en.json` 对齐；无障碍语义（`role="status"`、`role="alert"`、`role="note"`）完整。 |

## 3. 发现清单表

| 编号 | 级别 | 文件与位置 | 发现描述 | 处置建议 |
| --- | --- | --- | --- | --- |
| OBS-01 | 低（非阻塞） | `apps/admin/src/app/settings/ai/consent/ai-consent-workbench.tsx` (`handleConfirmMember`) | 成员确认进度目前为纯前端态，复用了 `snapshot.receipt?.signedAt ?? ''` 作为 `confirmedAt`，避免使用客户端时钟伪造时间戳。 | 后续如接入成员确认后端接口，建议改为持久化并展示服务端返回的成员确认时间。 |
| OBS-02 | 低（非阻塞） | `apps/admin/src/app/settings/ai/consent/ai-consent-workbench.tsx` (`POST` 请求) | 签署与撤回 `POST` 请求未显式附带 `Idempotency-Key` 请求头。 | 如服务端后续启用强幂等键校验，可在签署与撤回流程中补充每操作幂等键。 |

未发现高危、中级或阻塞性缺陷，评审结论：`APPROVED`。
