# 独立交叉评审报告：D2-OWN-INQUIRY-ITEMS-PG

- **评审任务 ID**：`XR-D2-OWN-INQUIRY-ITEMS-PG`
- **原任务 ID**：`D2-OWN-INQUIRY-ITEMS-PG`（锁测清单 `.eng/test-locks/D2-OWN-INQUIRY-ITEMS-PG-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 PostgreSQL 本人指派询盘商品明细快照读取（`listOwnInquiryItemsInDb`）的快照保真、全六阶段读取、单条只读 `20+1` 游标分页、改派复核与权限边界实现及锁定验收测试：
- `packages/db-repositories/tests/d2-own-inquiry-items-pg.test.ts`
- `.eng/test-locks/D2-OWN-INQUIRY-ITEMS-PG-tests.json`
- `packages/db-repositories/src/own-inquiry-items.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/D2-OWN-INQUIRY-ITEMS-PG-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/db-repositories exec vitest run tests/d2-own-inquiry-items-pg.test.ts` → `1 passed (1)`、`8 passed (8)`（6529ms）

## 2. 六维必查项核验

### 租户隔离
读取严格通过 `db.asTenant({ actor: 'MEMBER', readOnly: true, tenantId, userId })` 在目标租户下执行；跨租户（`shop` 与 `onboarding`）及已暂停租户（`paused`）完全隔离，且全部 8 项用例前后通过 `xmin` 与 6 张关联表行数快照校验零写入副作用。

### 权限矩阵
严格要求同时具备 `inquiry.view` 与 `inquiry.reply` 权限、在职有效成员资格及可用店铺状态：`VIEWER`、`EDITOR`、停用成员、非该店成员及 `SUSPENDED` 店铺一律抛出 `forbidden`；即使是全店可见角色（`OWNER`）也仅能读取当前指派给自己的询盘明细，改派后原销售立即返回 `null`。

### 幂等性
按 `(position, id)` 确定性排序，40 条明细精确分两页查询 `[21, 20]` 行并在第 40 条精准结束（`nextCursor: null`）；在游标位置之前插入新明细时续页仍按排序键稳定衔接，不漏行不重行。

### 错误处理
严格区分空商品篮（`{ items: [], nextCursor: null }`）与不存在/未指派/`SPAM`/测试单/跨店询盘（统一返回 `null`）；绝不从 `inquiry.product_ids` 反向重构商品篮；非法 UUID 与畸形游标均抛出 `invalid_input`。

### 敏感数据
商品明细仅投影 `id`、`productId`、`productName`、`quantity`、`unit` 5 个快照字段，完整保留高精度小数（如 `0.001`、`99999999999.999`）、原样 Unicode 与空白单位、以及商品更名/删除后的原始快照，不暴露 `buyer_email`、`attributes` 或内部 `note`。

### 规格逐条对照
逐条核对 D2-02 / D1-02 / A2-02/06 商品篮快照保真、全六阶段可读、单条只读 `20+1` 分页、实时改派失效、双权限门禁及零写库副作用六项要求，8 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
