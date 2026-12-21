# 独立交叉评审报告：D2-OWN-INQUIRY-NOTES-PG

- **评审任务 ID**：`XR-D2-OWN-INQUIRY-NOTES-PG`
- **原任务 ID**：`D2-OWN-INQUIRY-NOTES-PG`（锁测清单 `.eng/test-locks/D2-OWN-INQUIRY-NOTES-PG-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 PostgreSQL 本人指派询盘内部跟进备注读写（`addOwnInquiryNoteInDb` / `getOwnInquiryNoteInDb`）的幂等键合并、无正文审计同步落库、审计失败全事务回滚、实时归属/权限复核及边界校验实现与锁定验收测试：
- `packages/db-repositories/tests/d2-own-inquiry-notes-pg.test.ts`
- `.eng/test-locks/D2-OWN-INQUIRY-NOTES-PG-tests.json`
- `packages/db-repositories/src/own-inquiry-notes.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/D2-OWN-INQUIRY-NOTES-PG-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/db-repositories exec vitest run tests/d2-own-inquiry-notes-pg.test.ts` → `1 passed (1)`、`10 passed (10)`（8509ms）

## 2. 六维必查项核验

### 租户隔离
写入与读取均在 `{ tenantId, userId, actor: 'MEMBER' }` 作用域内执行（读操作附加 `readOnly: true`）；同一幂等键在不同询盘与不同租户间完全独立，跨租户读写一律拒绝或返回 `null`，且零触发通知、草稿、外发与 outbox 副作用。

### 权限矩阵
严格要求当前指派关系、`inquiry.view + inquiry.reply` 双权限、在职成员状态及可用店铺状态；角色降级为 `VIEWER`、成员 `SUSPENDED`、店铺 `SUSPENDED` 或询盘被置为 `SPAM` 时，连带幂等重试也立即拒绝并零写入，恢复后立即还原；改派后原销售失权、新指派人可读取既有共享备注并独立写入。

### 幂等性
相同 `(tenant, inquiry, user, idempotencyKey, body)` 并发或重复重试精准合并返回同一备注记录且只增 1 条事件与 1 条审计；同键异正文（含仅首尾空白不同）稳定返回 `conflict`；审计约束失败时整笔事务回滚，解除约束后同请求可精确提交一次。

### 错误处理
严格校验 UUID、非纯空白正文、20000 码点上限（支持 Emoji 满额）、零字节与孤立代理项拒收、以及 16–128 位幂等键字符集边界；历史无版本备注、`STATUS_CHANGE` 与 `SYSTEM` 备注均被备注读取器准确过滤返回 `null`。

### 敏感数据
新增备注关联的 `audit_log` 仅记录租户与操作人身份，严禁在审计载荷中泄漏备注正文或幂等键；返回体限定在 `{ id, body, createdAtIso }`。

### 规格逐条对照
逐条核对 D2-06/08 / A2-02/06 备注与无正文审计原子落库、幂等重放与冲突检测、审计失败回滚、跨租户与改派实时复核、权限/垃圾单复核及 20000 码点边界六项要求，10 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
