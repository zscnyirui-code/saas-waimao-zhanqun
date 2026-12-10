# ADM-PROD 商户后台产品页面 · 实现规格

来源：`docs/spec/modules/B4-产品信息管理.md`（B4-01、B4-02、B4-03、B4-05、B4-07、B4-08、B4-13 的后台部分）；Figma D09「产品」（8:727）、D24「产品编辑」（26:1777）。
数据表（已存在，不改迁移）：`0001_init.sql` 的 `product`、`product_category`；`0330_b4_products.sql` 的 `product_variant`、`product_copy`、`price_tier`、`product_revision`、`product_asset`（只读计数）；`fact`（只读：参数都是事实，B4-02）；`quote_line`（只读：被引用）。
完整度用 `@platform/industry-packs` 的 `createDefaultIndustryRegistry` 与 `resolveAttributesForCategory` 取行业包的必填属性。
不在本任务：批量导入与批量操作（B4-09）、媒体上传与挂图（B4-06，归 ADM-ASSET）、参数事实的录入与确认（归 ADM-FACT）、价格挂事实公开（归 ADM-FACT）、关联（B4-10，R2）、规格书生成（B4-12，R2）、版本对比与恢复（B4-13 的恢复部分，另开）、SEO。

## A. 服务端仓库（`apps/admin/src/server/products.ts`，入参带 `Db`）

所有读写经 `asMember`；租户号、用户号只取会话；错误码同 ADM-QUOTE（`not_found`、`invalid_input`、`invalid_transition`、`precondition_failed`、`forbidden`、`conflict`）。

0. 权限（矩阵 `product.manage`）：读要读权限（所有者、管理员、编辑写；业务、只读读；财务没有）；写要写权限。
   - 成本价、底价（`price_tier.kind` 为 `COST`、`FLOOR`）是内部数据：只有写权限的人看得到，读权限的人在列表、详情、价格汇总里都看不到这两类，也不计入任何汇总。
   - 版本快照里含成本与底价，所以 `revisions[].snapshot` 只给写权限的人，读权限的人只看到版本号、时间、作者与说明。
1. `listProducts(db, session, filter)` → `{ items, total, page, pageSize, counts }`
   - `filter`：`status?`（`DRAFT | ACTIVE | DISCONTINUED`）、`categoryId?`（含其下级分类）、`q?`（中文名、型号、SKU 里不区分大小写包含，最长 100 字）、`page?`（默认 1）、`pageSize?`（默认 20，最大 100）。非法 `invalid_input`。
   - 按 `sort_order`、`updated_at` 倒序、`id` 排序。
   - `items[i]`：`{ id, nameZh, modelNo, sku, status, category: { id, nameZh, path (祖先到自己的中文名，用 ' / ' 连接) } | null, variantCount, price: { currency, minMinor, maxMinor } | null, completeness (0～100 整数), updatedAt }`。`price` 取 `TIER`、`RANGE` 两类里第一个币种（按币种字母序）的最低与最高（RANGE 用 `price_max_minor` 作上限）；没有为 `null`。
   - `counts`：各状态数量与 `all`（受 `q`、`categoryId` 约束）。
2. `getProduct(db, session, id)` → 详情或 `null`（非 uuid 抛 `invalid_input`）。
   - `{ id, nameZh, modelNo, sku, slug, status, priceDisplay, category, createdAt, updatedAt, variants, prices, copies, canReadFactLedger, facts, completeness, revisions, assetCounts, usage, caps }`。
   - `variants`：`{ id, modelNo, sku, optionValues (对象，值为字符串), sortOrder }[]`，按 `sort_order`、`model_no`。
   - `prices`：`{ id, variantId, kind, currency, minQty, priceMinor, priceMaxMinor, public }[]`；`public` 为挂了事实、事实 `CONFIRMED` 且（没有有效期或有效期晚于今天，到期当天起失效，R-001）。排序：kind（TIER、RANGE、COST、FLOOR）、币种、`min_qty`。
   - `copies`：`{ locale, title, description, sellingPoints, applications, authorType, updatedAt }[]`，按语言。
   - `canReadFactLedger`：是否有本租户的 `fact.manage` 读或写权限。产品读取不授予台账读取。无此权限时，不加载下述台账行，`facts` 返回空数组，参数页不显示台账管理入口。已确认且未到期表示事实有效，不等同于该产品允许展示此事实；当前没有独立的参数展示授权绑定。产品资料、价目及完整度仍遵循各自规则。
   - 有台账读取权限的 `facts`：主体是本产品（`subject_type='PRODUCT'`）且状态为 `DRAFT`、`CONFIRMED`、`EXPIRED` 的事实 `{ id, attributeKey, value, unit, status, validUntil (YYYY-MM-DD|null) }[]`，按 `attribute_key`。
   - `completeness`：`{ score, items: { key, ok }[] }`。项目：`basic`（中文名与型号都有）、`category`（有分类）、`main_image`（有 `MAIN` 角色的产品图）、`copy_en`（有英文文案）、`price_or_inquiry`（有 TIER 或 RANGE，或价格展示设为 `INQUIRY`），再加行业包里该分类每个必填属性 `attr:<key>`（有一条 `CONFIRMED` 且未过期的事实，有效期晚于今天）。分类没有对应行业包品类时只取通用层与品类族层（GLOBAL、FAMILY）的必填属性；租户的行业包在注册表里找不到时不加属性项。`score = round(通过数 / 总数 × 100)`。
   - `revisions`：最近 20 个 `{ revision, authorType, authorId, changeNote, createdAt, snapshot? }`，倒序；`snapshot` 只给写权限的人。
   - `assetCounts`：各角色的数量（`MAIN`、`GALLERY`……），没有的不列。
   - `usage`：`{ quoteLines }`，引用本产品的报价行数。
   - `caps`：`{ canWrite, canActivate (score ≥ 80), seesInternalPrices }`。
3. `createProduct(db, session, input)` → id。`input`：`{ nameZh (1～200), modelNo? (≤100), sku? (≤100), slug?, categoryId? }`。`slug` 不给时由型号或名称里的 ASCII 字母数字转小写、其他字符换成 `-` 得出，为空就用 `p-` 加 8 位随机；与已有重复时自动加 `-2`、`-3`……。给了 `slug` 必须匹配 `^[a-z0-9-]+$`（≤100），重复抛 `conflict`。`categoryId` 必须是本租户的分类。状态 `DRAFT`。写第 1 个版本（`change_note='created'`）。
4. `updateProduct(db, session, id, patch)`：可改 `nameZh`、`modelNo`、`sku`、`slug`、`categoryId`、`priceDisplay`（`AUTO | INQUIRY`）；`null` 清空 `modelNo`、`sku`、`categoryId`（`nameZh`、`slug` 不能清空）。有改动才写一个新版本。
5. `setProductStatus(db, session, id, status)`：`DRAFT | ACTIVE | DISCONTINUED`；与当前相同抛 `invalid_transition`；改成 `ACTIVE` 时完整度低于 80 抛 `precondition_failed`（B4-08）。写版本。
6. 变体：`addVariant(db, session, productId, { modelNo (1～100), sku?, optionValues? })` → id；`updateVariant(db, session, variantId, patch)`；`removeVariant(db, session, variantId)`。`optionValues` 是对象，键匹配 `^[a-z][a-z0-9_]{1,63}$`，值是 1～100 字的字符串，最多 10 个键。同一产品型号重复、规格组合重复、SKU 重复抛 `conflict`。每次写版本。
7. 价格：`addPrice(db, session, productId, { kind, currency, priceMinor, minQty?, priceMaxMinor?, variantId? })` → id；`removePrice(db, session, priceId)`。`TIER` 必须有 `minQty`（正整数），其他不许有；`RANGE` 必须有 `priceMaxMinor` 且不小于 `priceMinor`，其他不许有；金额是非负安全整数；`variantId` 必须是本产品的变体；同一组合重复抛 `conflict`。只有写权限的人能加删（含 COST、FLOOR）。每次写版本。新加的价格不公开（不挂事实）。
8. 文案：`saveCopy(db, session, productId, locale, { title (1～200), description? (≤10000), sellingPoints? (每条 1～200，最多 10 条), applications? (同上) })`：`locale` 必须在站点语言表（`en, zh-CN, zh-TW, es, de, fr, pt, ar, ru, ja, vi, id, ms, th, ko`）里；有就更新、没有就新建，`author_type='USER'`、`edited_by` 本人。写版本。
9. 分类：`listCategories(db, session)` → `{ id, parentId, nameZh, slug, depth (1～3), path, productCount }[]`（按树的先序、同级按 `sort_order`、`name_zh`）；`createCategory(db, session, { nameZh (1～100), slug?, parentId? })` → id（slug 规则同产品；超过三级抛 `invalid_input`）。
10. `deleteProduct(db, session, id)`：只能删 `DRAFT` 或 `DISCONTINUED` 的（`ACTIVE` 抛 `invalid_transition`），写 `audit_log`（`action='product.delete'`，`metadata` 含名称、型号）。
11. 版本快照 `snapshot`：`{ product: {nameZh, modelNo, sku, slug, status, priceDisplay, categoryId}, variants, prices (含 COST、FLOOR), copies }`；`revision` 取该产品现有最大值 + 1；`author_type='USER'`、`author_id` 本人。

## B. 页面（`apps/admin/src/app/products/`）

1. `/products` 列表（Figma D09）：状态筛选标签（全部、上架、草稿、下架，带数量）、分类下拉、关键词搜索（GET）；桌面表格（产品、型号、分类、完整度、价格、状态、编辑），手机卡片；“新建产品”对话框（名称必填，型号、分类可选），建好后进编辑页。D09 里的“批量导入”不在本任务。
2. `/products/[id]`（Figma D24）：标题区（名称 · 型号、状态、最后修改）；标签页（GET `?tab=`）：基本信息（表单：名称、型号、SKU、slug、分类、价格展示；上架、下架、删除）、参数（事实列表，只读，链接到“资料与事实”）、价格与起订（价格表、新增、删除；COST、FLOOR 标“内部”，只给写权限的人）、变体（列表、新增、修改、删除）、多语言（每个语言一张表单）、版本历史；右栏完整度（逐项）、被引用、最近版本。只读角色看不到写入口。
3. 金额按币种格式显示；输入框用文字（`inputmode="decimal"`），服务端换算成最小货币单位。
4. 文案中英文成对（`products.*`）。键盘可走完全部操作；手机 390 宽下无横向滚动。

## 测试约束

- 由非实现方编写并锁定，新文件 `apps/admin/tests/adm-prod-products.test.ts`，用 `@platform/db/testing` 的 `createTestDb`。覆盖 A 节全部条目，含跨租户、角色（财务无权、业务与只读只读且看不到成本与底价和快照）、完整度计算与上架门槛、slug 生成与冲突、变体与价格规则、文案语言校验、版本递增、删除限制。
- 只在 PGlite 上跑，未在真实 PostgreSQL 上验证。

## C. 安全预审结果（只读子代理，PGlite 实测）

- 已修：
  - F1【低】版本说明里写了成本价、底价的类型与币种，只读角色看得到。现在统一写成“internal price changed”。
  - F3【中低】到期当天的事实仍算有效（可借此上架、把价格标成公开），与 R-001、core 的 `isFactUsable` 不一致。改成有效期晚于今天（UTC）。
  - F4【低】超大页码触发未映射的数据库错误。现在报 `invalid_input`。
  - P2【很低】刷新缓存时用表单里的产品号拼路径。不是 uuid 就不拼。
- 待办：
  - F2【中，纵深防御】`price_tier`、`product_revision` 的 RLS 只按租户、不按角色，成本价、底价和快照的“只给写权限”只靠应用层。需改迁移，已登记 FIX-B4-PRICE-RLS。
  - “今天”目前按 UTC 取，R-059 要求按租户时区。等租户时区字段统一后再改。
  - P1【低】AppError.message 带数据库原文，目前不外泄。
- F1、F3、F4 的回归测试需由非实现方补写（锁定测试不改）。
