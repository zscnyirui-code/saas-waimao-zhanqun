# 独立交叉评审报告：D3-OWN-MANUAL-DRAFT-SAVE-PG

- **评审任务 ID**：`XR-D3-OWN-MANUAL-DRAFT-SAVE-PG`
- **原任务 ID**：`D3-OWN-MANUAL-DRAFT-SAVE-PG`（锁测清单 `.eng/test-locks/D3-OWN-MANUAL-DRAFT-SAVE-PG-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 PostgreSQL 本人手动草稿保存（`saveOwnManualDraftInDb`）的受限成员单事务落库、幂等并发合并、跨租户键隔离、改派/降级/已废弃防复活校验及 Unicode 码点上限实现与锁定验收测试：
- `packages/db-repositories/tests/d3-own-manual-draft-save-pg.test.ts`
- `.eng/test-locks/D3-OWN-MANUAL-DRAFT-SAVE-PG-tests.json`
- `packages/db-repositories/src/own-manual-draft.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/D3-OWN-MANUAL-DRAFT-SAVE-PG-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/db-repositories exec vitest run tests/d3-own-manual-draft-save-pg.test.ts` → `1 passed (1)`、`9 passed (9)`（6039ms）

## 2. 六维必查项核验

### 租户隔离
保存操作在单次 `{ tenantId, userId, actor: 'MEMBER' }` 事务内执行；同一幂等键在 `a` 与 `b` 两租户完全独立创建各自草稿，且零修改 `outbound_message`、`event_outbox`、`event_delivery` 及 `inquiry.first_replied_at`。

### 权限矩阵
严格要求当前询盘指派人与 `inquiry.reply` 写权限，不因全队可见或 `OWNER` 角色放宽；非指派人、`VIEWER`、停用成员、未指派、测试单、`SPAM` 及跨租户请求一律抛出 `forbidden`；作者被降级为 `VIEWER` 后连带已授权幂等重试亦立即拒访。

### 幂等性
同键并发保存（含 `subject: undefined` 与 `subject: null` 等价归一）合并为单条 `DRAFT` 记录；同键异主题/异正文（含仅去空白）/异语种/异询盘返回 `conflict` 且零更新；已置为 `DISCARDED` 的草稿不可凭旧键复活（返回 `conflict`）；询盘改派后新负责人使用旧键返回脱敏 `conflict` 绝不暴露前任草稿。

### 错误处理
按 Unicode 码点校验主题上限 500、正文上限 20000（Emoji 满额通过），拒绝空询盘 ID、纯空白正文、非法语言码与过短幂等键并返回 `invalid_input` 且零部分写入。

### 敏感数据
审计与事件日志序列化扫描确认绝不包含 `SyntheticDraftOnly` 或 `SyntheticSubjectOnly`；改派冲突异常同样不泄漏前任作者 ID、草稿 ID 或草稿正文。

### 规格逐条对照
逐条核对 D3-01 / A2-02 / A2-06 受限单事务保存未发手动草稿、幂等并发合并与跨店隔离、异内容/已废弃防复活冲突、改派与降级动态复核及 500/20000 码点上限六项要求，9 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
