# ADM-ASSET 商户后台素材库页面 · 实现规格

来源：`docs/spec/modules/B5-素材库.md`（B5-01 来源标记、B5-02 焦点与派生文件的查看、B5-03 替代文本、B5-07 侵权提示与权利确认、B5-08 字幕确认、B5-09 检索、去重提示与存储用量）；`docs/spec/modules/B4-产品信息管理.md` B4-06 的挂图部分；Figma D11「素材库」（8:1205）。
数据表（已存在，不改迁移）：`0001_init.sql` 与 `0320_b5_assets.sql` 的 `asset`、`asset_rendition`、`asset_rights`；`0330_b4_products.sql` 的 `product_asset`（挂图，`product_asset_guard`：主图、证书图只能是实拍，主图必须是图片；每个产品或变体一张主图）；`product`、`product_variant`（只读）；`brand.logo_asset_id`、`certificate.display_asset_id`（只读，算引用）；`source_file`（只读，文件名）；`audit_log`。
不在本任务：上传、病毒扫描、隐私信息去除（B1）；派生图与字幕的生成（工作流）；修图与场景合成（B5-04、B5-05）；内容凭证（B5-06）；感知哈希的计算（只读 `phash`）；配额与计费。

## A. 服务端仓库（`apps/admin/src/server/assets.ts`，入参带 `Db`）

所有读写经 `asMember`；租户号、用户号只取会话；SQL 参数化。错误码同 ADM-QUOTE（`not_found`、`invalid_input`、`invalid_transition`、`precondition_failed`、`forbidden`、`conflict`）。数据库拒绝：`42501` → `forbidden`，`23514`（`product_asset_guard`、`asset_origin_guard` 等触发器）→ `precondition_failed`，CHECK 约束违反 → `invalid_input`，`23505` → `conflict`，`23503`、`22P02`、`23502` → `invalid_input`。

0. 权限（矩阵 `product.manage`，“产品与素材”）：所有者、管理员、编辑写；业务、只读读；财务没有（读写都 `forbidden`）。
1. 分组（页面上的筛选签）`ASSET_GROUPS`：
   - `all` 全部；`product` 产品图（挂在某个产品上、角色是 `MAIN` 或 `GALLERY`）；`factory` 工厂实拍（`gallery_group` 不为空）；`certificate` 证书（挂在产品上角色是 `CERTIFICATE`，或是某张证书的展示图）；`video` 视频（`kind='VIDEO'`）；`ai` AI 生成或编辑（`origin` 是 `AI_GENERATED` 或 `AI_EDITED`）；`unused` 未被使用（引用数为 0）；`rights` 待确认权利（`rights_issues` 不为空且 `rights_confirmed_at` 为空）。
   - 引用数 = `product_asset` 行数 + 作为品牌标志的次数 + 作为证书展示图的次数。
2. `listAssets(db, session, filter)` → `{ items, total, page, pageSize, counts }`
   - `filter`：`group?`（上面之一，默认 `all`）、`kind?`（`IMAGE | VIDEO | DOCUMENT`）、`origin?`（`UPLOADED | AI_GENERATED | AI_EDITED | LICENSED_STOCK`）、`productId?`（uuid，挂在该产品上的）、`tag?`（1～40 字，精确匹配，不区分大小写）、`q?`（文件名、标签里不区分大小写包含，最长 100 字）、`page?`（默认 1）、`pageSize?`（默认 24，最大 100）。非法 `invalid_input`；页码使偏移超过 2147483647 也是 `invalid_input`。
   - 排序：`created_at` 倒序、`id`。
   - `items[i]`：`{ id, fileName, kind, origin, mimeType, sizeBytes, width, height, durationSec, tags, galleryGroup, isFactualDepiction, rightsPending (boolean), altLocales (有替代文本的语言，按字母序), usageCount, createdAt }`。
     - `fileName`：有来源资料的取 `source_file.file_name`，否则取 `storage_key` 最后一个 `/` 之后的部分。
   - `counts`：每个分组的数量（受 `kind`、`origin`、`productId`、`tag`、`q` 约束，不受 `group` 约束）。
3. `getAsset(db, session, id)` → 详情或 `null`（非 uuid 抛 `invalid_input`）。
   - 列表项字段，加：`aiModel`、`aiProvider`、`altText`（语言 → 文本的对象）、`focal: { x, y } | null`、`sha256`、`qualityScore`、`rightsIssues`、`rightsConfirmedBy: { id, name } | null`、`rightsConfirmedAt`、`rightsNote`、`sourceFile: { id, fileName } | null`、`derivedFrom: { id, fileName } | null`、`renditions: { id, purpose, format, width, height, locale, sizeBytes, confirmedAt }[]`（按用途、格式、宽度）、`rights: { id, kind, licensor, licenseRef, scope, validUntil, confirmedBy: { id, name }, confirmedAt, note }[]`（按确认时间倒序）、`usages`、`duplicates`、`caps`。
   - `usages`：`{ type: 'product', productId, productName, variantModel | null, role }`、`{ type: 'brand_logo' }`、`{ type: 'certificate', certificateId, label ("认证种类 证书编号") }`，最多 50 条。
   - `duplicates`：本租户里 `sha256` 相同、或 `phash` 相同（都不为空）的其他素材 `{ id, fileName, reason: 'same_file' | 'similar' }[]`（最多 20 条）。
   - `caps`：`{ canWrite, canBeMain (origin = UPLOADED 且 kind = IMAGE), canDelete (有写权限且引用数为 0) }`。
4. `updateAsset(db, session, id, patch)`：可改
   - `tags`：数组，最多 20 个，每个去首尾空白后 1～40 字，按小写去重（保留第一次出现的写法）。
   - `altText`：对象，键必须是站点语言（`en, zh-CN, zh-TW, es, de, fr, pt, ar, ru, ja, vi, id, ms, th, ko`），值是 1～250 字的字符串（去首尾空白）或 `null`（删除该语言）；与原有的合并。
   - `focal`：`{ x, y }`（0～1，保留三位小数）或 `null`。
   - `galleryGroup`：`WORKSHOP | EQUIPMENT | TESTING | WAREHOUSE | TEAM` 或 `null`。
   - `rightsNote`：≤500 字或 `null`。
   - 至少有一项，否则 `invalid_input`。写 `audit_log`：`action='asset.update'`，`target_type='asset'`，`metadata.fields` 是改动的字段名。
5. `setAssetOrigin(db, session, id, { origin, aiModel? })`（B5-01 事后改标）：目标只能是 `AI_GENERATED`、`AI_EDITED`、`LICENSED_STOCK`；与当前相同抛 `invalid_transition`；改成 `UPLOADED` 或从 AI、图库改走的由数据库拒绝（`precondition_failed`）——目标为 `UPLOADED` 时直接 `invalid_transition`。目标是两种 AI 时必须有 `aiModel`（1～100 字），否则 `invalid_input`。同时把 `is_factual_depiction` 置为 `false`。正被用作产品主图、证书图或证书展示图的，数据库拒绝（`precondition_failed`）。写 `audit_log`（`asset.origin`，`metadata` 含旧来源与新来源）。
6. `confirmRights(db, session, id, input)` → 权利记录 id（B5-07、B5-01 图库授权）：
   - `input`：`{ kind ('STOCK_LICENSE' | 'LOGO_PERMISSION' | 'PORTRAIT_CONSENT'), licensor? (≤200), licenseRef? (≤200), scope? (≤500), validUntil? (YYYY-MM-DD), note? (≤500) }`。`STOCK_LICENSE` 缺 `licensor` 或 `licenseRef` 是 `invalid_input`。
   - 插入 `asset_rights`（`confirmed_by` 本人）。素材有 `rights_issues` 且还没确认的，同一事务把 `rights_confirmed_by` 设为本人、`rights_confirmed_at` 设为现在。
   - 写 `audit_log`（`asset.rights_confirm`，`metadata` 含 `kind`）。
7. `attachToProduct(db, session, assetId, { productId, role, variantId? })`（B4-06）：
   - `role`：`MAIN | GALLERY | VIDEO | DATASHEET | MANUAL | PHOTOMETRIC | CERTIFICATE`。产品、变体必须是本租户的（变体必须属于该产品），否则 `invalid_input`。
   - 素材有未确认的权利问题（`rights_issues` 不为空且未确认）时 `precondition_failed`（B5-07：确认前不能用于公开内容）。
   - 主图、证书图只能是实拍，主图必须是图片：由数据库拒绝（`precondition_failed`）——这是 B5 的验收“AI 生成的图片无法被设为产品主图”。
   - `role='MAIN'` 而该产品（同一变体或都没有变体）已有别的主图时，旧主图在同一事务里改成 `GALLERY`。
   - 同一素材已挂在该产品上：角色不同就改角色（按上一条处理主图），相同就 `conflict`。
   - `match_method='MANUAL'`，`confirmed_by` 本人、`confirmed_at` 现在，`sort_order` 取该产品现有最大值 + 1。写 `audit_log`（`asset.attach`，`metadata` 含 `productId`、`role`）。
8. `detachFromProduct(db, session, assetId, productId)`：没挂着就 `not_found`。写 `audit_log`（`asset.detach`）。
9. `confirmSubtitle(db, session, renditionId)`（B5-08）：只能确认 `purpose='SUBTITLE'` 的派生文件（否则 `invalid_input`）；已确认的 `invalid_transition`。`confirmed_by` 本人。
10. `deleteAsset(db, session, id)`：引用数不为 0 时 `precondition_failed`；其他表的外键挡住时也报 `precondition_failed`。派生文件与权利记录随之删除（外键级联）。写 `audit_log`（`asset.delete`，`metadata` 含 `fileName`、`sha256`）。存储里的文件由清理工作流处理，不在本任务。
11. `assetStats(db, session)` → `{ total, storageBytes (素材加派生文件的字节数), byKind: { IMAGE, VIDEO, DOCUMENT }, aiCount, unusedCount, rightsPending, publicMissingAlt, duplicateGroups }`。
    - `publicMissingAlt`：挂在产品上角色为 `MAIN` 或 `GALLERY`、且没有英文（`en`）替代文本的图片数（B5 验收“所有公开图片都有替代文本”的后台提示）。
    - `duplicateGroups`：`sha256` 相同的素材组数（每组 2 张及以上）。
12. `assetCapabilities(db, session)` → `{ canWrite }`；`listAssetProducts(db, session)` → `{ id, name ("中文名 · 型号"), variants: { id, modelNo }[] }[]`（最多 200 个，挂图对话框用）。

## B. 页面（`apps/admin/src/app/assets/`）

1. `/assets`（Figma D11）：标题“素材库”，副标题显示已用存储与“上传时自动去除 GPS 等隐私信息；AI 生成的图会打标，不能冒充实拍”；右上角“上传素材”（上传属于资料进件，按钮链接到资料与事实页并说明）。分组筛选签（带数量），再加类型、来源下拉与搜索（GET）。网格卡片：缩略图位（按来源着色的占位，显示类型图标与尺寸）、文件名、来源徽标（AI 生成橙色、图库、实拍）、引用说明（“N 处引用”“未被使用”）、待确认权利与缺替代文本的提醒。分页。
2. 素材详情抽屉（`?asset=<id>`，GET 可分享）：基本信息（类型、尺寸、大小、来源、模型、哈希、来源资料、派生自）；替代文本（每个语言一行，可增删改）；焦点（x、y 数值输入）；标签与工厂图库分组；权利问题与“确认有权使用”表单、权利记录；派生文件列表（字幕可确认）；被引用位置；相似或重复的素材；挂到产品（产品、变体、角色；不能做主图的素材在主图选项旁说明原因）、从产品取下；改标来源；删除（有引用时不可用并说明）。只读角色看不到写入口。
3. 统计条：存储用量、AI 素材数、未被使用、待确认权利、公开图缺替代文本。
4. 文案中英文成对（`assets.*`）；键盘可走完全部操作；手机 390 宽下无横向滚动。

## 测试约束

- 由非实现方编写并锁定，新文件 `apps/admin/tests/adm-asset-assets.test.ts`，用 `@platform/db/testing` 的 `createTestDb`。素材用超级用户直接插入（上传不在本任务）。覆盖 A 节全部条目，含跨租户、角色（财务无权，业务与只读只读），AI 图不能挂成主图、图库图不能挂成证书图，主图替换，权利未确认不能挂，替代文本语言校验与合并删除，标签规整，改标来源规则，删除限制，统计数字，审计记录。
- 只在 PGlite 上跑，未在真实 PostgreSQL 上验证。

## C. 安全预审结果（只读子代理，PGlite 实测）

- 已修：
  - C1【中】用已过期的授权就能清掉“待确认权利”。现在 `confirmRights` 的 `validUntil` 必须晚于今天（UTC），否则 `invalid_input`。
  - C4【低】被收款码（`payment_link.qr_asset_id`）引用的素材显示为未被使用、可删除。现在引用数计入收款码，`usages` 多一种 `{ type: 'payment_qr' }`；被收款码引用的素材不能改标来源（`precondition_failed`）。
  - C5【低，个人数据】没有写权限的角色能看到权利记录的授权方、编号、范围、备注（肖像同意书可能带身份信息）。现在这四项只给有写权限的人，其余人为 `null`。
  - 功能：同角色但换变体不再报 `conflict`，按改动处理；焦点只填一个坐标时按非法处理，不再悄悄写成 0。
- 待办（已登记 FIX-B5-RIGHTS，需改迁移或改锁定测试的口径）：
  - C2【中低】权利确认不核对问题与授权种类是否对应（人脸用品牌授权也能清掉）。锁定测试按“有一条确认即可”断言，改口径要先改规格。
  - C3【中低】确认后又检测出新问题，确认状态不复位；授权正常到期后也不复位。需要数据库触发器或定时任务。
  - P1【中，推演】别的写入路径（`bindProductAssetInDb`、今后写证书展示图的代码）与改标来源之间有写偏斜，守卫触发器读素材应加 `FOR SHARE`。
  - P2【中低】B5-07 只在 `attachToProduct` 一处把关，品牌标志、证书展示图、其他模块的软引用不检查。
  - P3【低】F2、F4 对素材的软引用没有外键，删除不会被挡住。
  - P4【低】删除审计记了文件名（锁定测试要求），文件名可能带个人信息。
- 回归测试由非实现方补写（`apps/admin/tests/adm-asset-review.test.ts`）。
