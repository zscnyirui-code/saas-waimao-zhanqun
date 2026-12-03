# ADM-INQ 商户后台询盘收件箱 · 实现规格

来源：`docs/spec/modules/D2-询盘收件箱.md`（D2-01～D2-10 的界面与应用层部分）、`packages/core` 的 `inquiryMachine`（状态流转）与 `PERMISSION_MATRIX`（`inquiry.view` / `inquiry.reply` / `inquiry.export`）、迁移 `0001_init.sql`、`0500_d1_inquiry_intake.sql`、`0510_d2_inbox.sql`（不改迁移）。
不在本任务：Chatwoot 同步（D2-12）、自动分配规则的执行（D2-04 规则部分由入库工作流做）、合并重复（D2-07）、送模型前的个人数据替换（D2-08 前半，归 ai-gateway）、保留期清理（D2-11，归清理任务）、超时升级通知（D2-05 升级部分，归 A6）、起草回复与生成报价（D3、E1，本任务只放入口链接）。

## A. 服务端仓库（`apps/admin/src/server/inquiries.ts`，入参带 `Db`，便于用 PGlite 测）

所有读写经 `db.asTenant({ tenantId, userId, actor: 'MEMBER' }, tx => …)`，租户号、用户号只取会话。

0. 成员与权限：每个函数先在同一事务里读 `membership`（本租户、本用户、`status='ACTIVE'`）。没有或已停用：抛 `AppError('forbidden')`。角色按 `@platform/core` 的 `can` / `accessOf` 判断：
   - 读（列表、详情）要 `inquiry.view` 读权限；改（状态、分配、备注、标签）要 `inquiry.reply` 写权限；导出要 `inquiry.export` 写权限。不够抛 `AppError('forbidden')`。
   - `own_only_if_configured`：角色为 SALES 且 `tenant.sales_sees_own_inquiries_only = true` 时，只能看到、改动 `assignee_id = 本人` 的询盘；别人的询盘对他等同不存在（详情返回 `null`，改动抛 `not_found`）。
   - `redact_contact`：VIEWER 角色读到的 `buyerEmail`、`buyerPhone` 为 `null`，并带 `contactRedacted: true`；其他角色 `contactRedacted: false`。
1. `listInquiries(db, session, filter)` → `{ items, total, page, pageSize }`
   - `filter`：`status?`（单个状态）、`assignee?`（`'me'` | `'unassigned'` | 用户 uuid）、`country?`（两位大写）、`productId?`（uuid，命中 `product_ids` 任一）、`quality?`（`HIGH_INTENT` | `NORMAL` | `SUSPICIOUS`）、`channel?`、`q?`（在买家姓名、公司、邮箱、标题里不区分大小写包含，最长 100 字）、`page?`（从 1 起，默认 1）、`pageSize?`（默认 20，最大 100）。非法取值（未知状态、国家格式不对、uuid 不对、页码小于 1）抛 `AppError('invalid_input')`。
   - 默认不含 `is_test = true` 的测试询盘；不给 `status` 时不含 `SPAM`（垃圾只在筛 `status='SPAM'` 时出现）。
   - 按 `received_at` 倒序，再按 `id` 稳定排序。`total` 是满足条件的总数（同样受只看自己的约束）。
   - `items[i]`：`{ id, status, channel, buyerName, buyerCompany, buyerEmail, buyerPhone, buyerCountry, subject, qualityTier, tags, assigneeId, receivedAt (Date), firstRepliedAt (Date|null), waitingMinutes (number|null), overdue (boolean), contactRedacted }`。
   - `waitingMinutes`：还没首次回复（`first_replied_at` 为空）且状态不是 `WON`/`LOST`/`SPAM` 时，为现在减 `received_at` 的整分钟数；否则 `null`。`overdue`：`waitingMinutes` 不为空且大于等于本租户 `inquiry_setting.first_response_target_minutes`（没有设置行时默认 120）。
2. `getInquiry(db, session, id)` → 详情或 `null`（不存在、别的租户、测试询盘、只看自己时不是自己的，都返回 `null`；`id` 不是 uuid 抛 `invalid_input`）。
   - 字段：列表项全部字段，加 `message`、`language`、`translations`（库里原样）、`summary`（`translations[后台语言].summary`，退回 `summary_zh`，都没有为 `null`；后台语言由第 4 个参数 `uiLocale` 给出，默认 `'zh-CN'`）、`products: { id, name }[]`（`product_ids` 里本租户存在的产品；名称取 `product.name_zh`）、`referrerUrl`、`landingUrl`、`utm`、`events`、`allowedNextStatuses`。
   - `events`：本询盘的 `inquiry_event` 按 `created_at`、`id` 正序，`{ id, type, actorType, actorId, payload, createdAt }`。
   - `allowedNextStatuses`：按 `inquiryMachine` 由当前状态出发、`by` 含 `'human'` 的目标状态（含 `'*'` → `SPAM`，当前已是 `SPAM` 时不含 `SPAM`），去重；没有 `inquiry.reply` 写权限时为空数组。
3. `changeInquiryStatus(db, session, id, to)`：`to` 不是合法状态抛 `invalid_input`；按 `inquiryMachine` 以人工身份核对，不允许的流转抛 `AppError('invalid_transition')` 且不写入；与当前状态相同也算不允许。通过时更新 `status`，并插入 `inquiry_event`（`type='STATUS_CHANGE'`、`actor_type='USER'`、`actor_id=本人`、`payload={from,to}`）。返回 `{ status: to }`。
4. `assignInquiry(db, session, id, assigneeUserId | null)`：目标必须是本租户 `ACTIVE` 成员且其角色有 `inquiry.reply` 写权限，否则抛 `invalid_input`；`null` 表示取消分配。更新 `assignee_id`，插入 `ASSIGN` 事件（`payload={from,to}`，值为用户 id 或 `null`）。与当前相同时不写事件、直接返回。
5. `addInquiryNote(db, session, id, text, mentionUserIds = [])`：`text` 去首尾空白后 1～4000 字，否则 `invalid_input`；`mentionUserIds` 最多 20 个，每个都必须是本租户 `ACTIVE` 成员，否则 `invalid_input`。插入 `NOTE` 事件（`payload={text, mentions}`）。返回新事件 id。
6. `setInquiryTags(db, session, id, tags)`：每个去首尾空白、去掉空串、按原样去重（保留首次出现的顺序）；单个最长 40 字、最多 20 个，超出抛 `invalid_input`。与现有相同不写事件；否则更新 `tags` 并插入 `TAGS_CHANGED` 事件（`payload={added, removed}`）。返回规整后的数组。
7. `exportInquiriesCsv(db, session, filter, { reverified })`：`reverified !== true` 抛 `AppError('precondition_failed')`（界面先做一次邮箱验证码再验证）；要 `inquiry.export`。按 `listInquiries` 同样的过滤（不分页，最多 5000 行）输出 CSV 字符串：首行表头 `id,received_at,status,channel,buyer_name,buyer_company,buyer_email,buyer_phone,buyer_country,subject,quality_tier,tags,assignee_id`；字段按 RFC 4180 转义（含逗号、引号、换行的加双引号，引号翻倍）；以 `=`、`+`、`-`、`@`、制表符、回车开头的单元格前加单引号防公式注入；`tags` 用 `;` 连接；时间为 ISO 8601。同一事务插入 `audit_log`（`actor_type='USER'`、`actor_id=本人`、`action='inquiry.export'`、`target_type='inquiry'`、`metadata={rows, filter}`）。返回 `{ csv, rows }`。
8. `listAssignableMembers(db, session)` → `{ userId, displayName, role }[]`：本租户 `ACTIVE` 成员中有 `inquiry.reply` 写权限的，按显示名排序。供分配下拉与“提到同事”用。
9. `countUnrepliedInquiries(db, session)` → 数字：状态为 `NEW` 且非测试的询盘数（受只看自己的约束）。首页“未回复询盘”用。

## B. 页面（`apps/admin/src/app/inquiries/`）

1. `/inquiries` 列表：筛选栏（状态、负责人、国家、质量、关键词；表单 GET 提交，地址可分享）；桌面为表格，手机为单列卡片；每行显示买家、公司、国家、标题、状态徽标、等待时长（超时标红）、负责人；分页。空状态写明“还没有询盘”或“没有符合条件的询盘”。
2. `/inquiries/[id]` 详情：原文、译文与摘要（有则显示）、买家信息（只读角色显示“已隐藏”）、涉及产品、来源（渠道、来源页、落地页、推广参数）、时间线；右侧（手机在下方）操作区：状态下拉（只列允许的下一状态）、分配下拉、标签编辑、备注（可选提到同事）、快捷操作“标记垃圾”“起草回复”“生成报价”（后两项链到 D3、E1 的入口，未接入时按钮禁用并写明）。操作走 server action，成功后刷新页面数据；错误按错误码显示中英文提示。
3. 导出：列表页“导出 CSV”按钮 → 对话框发送邮箱验证码 → 输入正确后下载当前筛选结果。只在有导出权限时显示按钮。
4. 首页“未回复询盘”数字改用 `countUnrepliedInquiries`；数据库不可用或没有成员身份时仍显示“待接入”。
5. 文案中英文成对（`packages/i18n/messages/*.json` 新增 `inquiries.*`）。键盘可走完全部操作；手机 390 宽下无横向滚动。

## 测试约束

- 由非实现方编写并锁定，新文件 `apps/admin/tests/adm-inq-inquiries.test.ts`，用 `@platform/db/testing` 的 `createTestDb`（进程内 PGlite，已跑全量迁移），参考 `apps/admin/tests/c3-puck-b-pages.test.ts` 造数据的方式。覆盖 A 节全部条目，含跨租户、只看自己、只读隐藏联系方式、非法流转、CSV 转义与公式注入、导出写审计。
- 只在 PGlite 上跑，未在真实 PostgreSQL 上验证。

## C. 预审补充（安全预审 2026-12-03，补测试见 `apps/admin/tests/adm-inq-review.test.ts`）

1. 看不到联系方式的角色（`redact_contact`）用 `q` 搜索时只匹配买家姓名、公司与标题，不匹配邮箱；否则能按命中与否逐字猜出被隐藏的邮箱（预审 C1，中）。
2. CSV 单元格含分号也加双引号（列表分隔符为分号的地区，预审 P1）。
3. 再次验证的失败计数表与登录共用上限（预审 C2）；本机预览库在 `NODE_ENV=production` 下不启用（预审 P3）；导出路由在没有 Origin 时要求 `Sec-Fetch-Site: same-origin`，再次验证抛错按验证失败处理（预审 P6）。
4. 留到后续：正文与事件 payload 里的联系方式对只读角色的遮蔽（D2-08 后半，预审 P2）；再次验证码加用途区分与限速、按身份服务核对本人邮箱（M-A1，预审 P4）；`@platform/db` 的非成员错误改为带错误码（预审 P5）。
