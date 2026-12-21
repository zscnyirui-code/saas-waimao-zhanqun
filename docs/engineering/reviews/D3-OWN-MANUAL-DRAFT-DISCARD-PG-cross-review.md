# 独立交叉评审报告：D3-OWN-MANUAL-DRAFT-DISCARD-PG

- **评审任务 ID**：`XR-D3-OWN-MANUAL-DRAFT-DISCARD-PG`
- **原任务 ID**：`D3-OWN-MANUAL-DRAFT-DISCARD-PG`（锁测清单 `.eng/test-locks/D3-OWN-MANUAL-DRAFT-DISCARD-PG-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 PostgreSQL 本人手动草稿废弃（`discardOwnManualDraftInDb`）的字面快照乐观锁、保留幂等键防复活、单事务无正文审计同步落库与失败回滚、严格作者+当前指派双绑定及 Unicode 满额边界校验实现与锁定验收测试：
- `packages/db-repositories/tests/d3-own-manual-draft-discard-pg.test.ts`
- `.eng/test-locks/D3-OWN-MANUAL-DRAFT-DISCARD-PG-tests.json`
- `packages/db-repositories/src/own-manual-draft-discard.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/D3-OWN-MANUAL-DRAFT-DISCARD-PG-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/db-repositories exec vitest run tests/d3-own-manual-draft-discard-pg.test.ts` → `1 passed (1)`、`11 passed (11)`（7428ms）

## 2. 六维必查项核验

### 租户隔离
废弃操作在单次 `{ tenantId, userId, actor: 'MEMBER' }` 事务内执行，精准修改目标草稿的 `status = 'DISCARDED'` 并保持同询盘兄弟草稿、跨租户草稿及其他 6 张外发/询盘表零变动；跨租户或错配 `(inquiryId, draftId)` 一律抛出 `forbidden`。

### 权限矩阵
严格要求同时满足当前询盘指派人、草稿原作者（`created_by`）、`inquiry.reply` 权限、在职成员及可用店铺状态：`OWNER` 不能废弃前任销售草稿，降级为 `VIEWER`、停用成员、暂停店铺、测试单、`SPAM`、以及历史已发/富化/AI 草稿均抛出 `forbidden`；即使精确重试在询盘改派后也会立即被拒。

### 幂等性
已废弃草稿保留 `idempotency_key` 防止同键复活（重调保存返回 `conflict`）；并发双调用合并为单次状态变更与单条审计；同快照重复重试幂等返回 `{ id, status: 'DISCARDED' }` 且零额外修改；审计约束触发失败时整笔事务回滚并返回 `internal`，解除约束后重试精准落库一次。

### 错误处理
逐字比对 `expectedLanguage`（区分大小写）、`expectedSubject`（严格区分 `null` 与 `''` 及首尾空白）与 `expectedBody`，不匹配一律返回 `conflict` 且错误体绝不回显草稿正文或主题；接受 500 码点主题与 20000 码点正文满额上限，越界、缺省字段及非法 ID 返回 `invalid_input`。

### 敏感数据
写入的 `reply_draft.discard` 审计日志 `metadata` 严格为 `{}`，且 `conflict` 异常不泄漏 `SyntheticSubject` 或 `SyntheticDraft`。

### 规格逐条对照
逐条核对 D3-01 / D3-06 / A2-02 / A2-06 单事务软废弃防复活、字面乐观锁、无文本审计与回滚、作者+指派+权限+店铺多重门禁及满额码点边界六项要求，11 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
