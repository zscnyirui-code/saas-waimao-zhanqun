# ADM-CRM 商户后台客户与线索 · 实现规格

来源：`docs/spec/modules/D4-客户与线索.md`（D4-01～D4-05 的界面与应用层部分）；Figma D03「客户与线索」（6:329）、D25「客户详情」（26:2004）。
数据表（已存在，不改迁移）：`0520_d4_contact_company.sql` 的 `company`、`contact`、`inquiry.contact_id`；`0550_d4_deal_task_activity.sql` 的 `deal`、`task`、`activity`。
不在本任务：CSV 导入（D4-06）、按买家导出或擦除（D4-08，破坏性操作，另开任务配 OX7 确认弹窗）、公司去重合并、名片识别（D4-07，R3）、到期推送（归 A6）。

## A. 服务端仓库（`apps/admin/src/server/crm.ts`，入参带 `Db`，便于用 PGlite 测）

所有读写经 `apps/admin/src/server/member.ts` 的 `asMember`（内部是 `db.asTenant`，非成员转 `AppError('forbidden')`），租户号、用户号只取会话。

0. 权限：权限矩阵里没有单列“客户”，按买家数据处理，沿用询盘的三项：
   - 读（列表、详情）要 `inquiry.view` 读权限；写（建、改公司与联系人，商机，任务，备注）要 `inquiry.reply` 写权限；不够抛 `forbidden`。
   - `redact_contact`（VIEWER）：联系人的 `email`、`phone` 为 `null`，并带 `contactRedacted: true`。
   - `own_only_if_configured`（SALES 且 `tenant.sales_sees_own_inquiries_only = true`）：只能看到、改动“与自己有关”的公司——该公司下有联系人的询盘分配给了自己，或有自己负责的商机（`deal.owner_membership_id` 是自己的成员号），或公司由自己创建（`company.created_by`）。其他公司等同不存在（详情 `null`，改动 `not_found`）。没有公司的联系人同理按联系人判断。
1. `listCompanies(db, session, filter)` → `{ items, total, page, pageSize, counts }`
   - `filter`：`segment?`（`all` 默认 | `active` | `new` | `won` | `dormant`）、`q?`（公司名、联系人姓名、联系人邮箱里不区分大小写包含，最长 100 字）、`country?`（两位大写）、`tag?`（单个标签精确匹配）、`page?`（默认 1）、`pageSize?`（默认 20，最大 100）。非法取值抛 `invalid_input`。
   - `lastInteractionAt`：该公司下联系人的询盘 `received_at`、该公司的 `activity.occurred_at`（含挂在其联系人、商机上的）里最晚的；都没有时用 `company.created_at`。
   - 分段：`active` 为最近互动在 30 天内；`new` 为公司创建在 30 天内且没有任何商机；`won` 为有 `stage='WON'` 的商机；`dormant` 为最近互动早于 90 天。`counts` 给出五个分段各自的数量（同样受只看自己约束）。
   - 按 `lastInteractionAt` 倒序、再按 `id` 排序。
   - `items[i]`：`{ id, name, country, tags, primaryContact: { id, name } | null, inquiryCount, wonAmounts: { currency, amountMinor }[], lastInteractionAt (Date) }`。`primaryContact` 取该公司最早建的联系人。`wonAmounts` 按币种汇总 WON 商机的 `amount_minor`（整数，最小货币单位），没有为空数组。
2. `getCompany(db, session, id)` → 详情或 `null`（不存在、别的租户、只看自己时无关，都返回 `null`；`id` 不是 uuid 抛 `invalid_input`）。
   - 字段：`{ id, name, emailDomain, website, country, tags, source, createdAt, contacts, deals, tasks, timeline, stats, contactRedacted }`。
   - `contacts`：`{ id, name, email, phone, country, language, tags }[]`，按创建时间正序；VIEWER 的 `email`、`phone` 为 `null`。
   - `deals`：`{ id, title, stage, amountMinor, currency, nextFollowUpOn (YYYY-MM-DD 字符串或 null), closeReason, ownerUserId }[]`，按 `updated_at` 倒序。
   - `tasks`：挂在该公司联系人或商机上的任务 `{ id, title, status, dueAt (Date|null), assigneeUserId, contactId, dealId }[]`，`OPEN` 在前，再按 `due_at` 正序（空的最后）。
   - `timeline`：合并该公司联系人的询盘（`kind='INQUIRY'`，标题取询盘标题）与 `activity`（挂在该公司、其联系人或其商机上的），`{ kind, title, at (Date), actorId }[]`，按时间倒序，最多 50 条。
   - `stats`：`{ inquiryCount, wonAmounts, openDeals, openTasks }`。
3. `createCompany(db, session, input)`：`{ name (1～300 字), emailDomain?, website?, country?, tags? }`。规整：名称去首尾空白；域名转小写；标签同询盘的规整规则（去空白、去空串、去重，单个最长 40 字、最多 30 个）。`source='MANUAL'`，`created_by=本人`。域名格式不对、与本租户已有公司重复：`invalid_input` / `conflict`。返回新 id。
4. `updateCompany(db, session, id, patch)`：可改 `name`、`emailDomain`、`website`、`country`、`tags`，规则同上；`null` 表示清空（`name` 不能清空）。
5. `createContact(db, session, input)`：`{ companyId?, name?, email?, phone?, country?, language? }`，`name`、`email`、`phone` 至少一个；邮箱转小写；电话须为 E.164（`+` 加 6～15 位数字）；同租户同邮箱已有联系人抛 `conflict`。`companyId` 必须是本租户且当前可见的公司，否则 `invalid_input`。返回新 id。
6. `updateContact(db, session, id, patch)`：可改上面这些字段与 `companyId`，规则同上；不能把三项身份字段都清空。
7. `createDeal(db, session, input)`：`{ title (1～200 字), companyId?, contactId?, amountMinor?, currency?, nextFollowUpOn?, ownerUserId? }`。金额是非负整数（最小货币单位），金额与币种要么都给要么都不给，币种为三位大写字母；`ownerUserId` 必须是本租户在职成员（存成其 `membership.id`），默认是本人；`companyId`、`contactId` 必须本租户可见。阶段为 `NEW`。返回新 id。
8. `updateDealStage(db, session, id, stage, closeReason?)`：`stage` 取 `NEW | IN_PROGRESS | QUOTED | NEGOTIATING | WON | LOST`，与当前相同抛 `invalid_transition`；`closeReason` 只在 `WON`、`LOST` 时可给（1～1000 字），`LOST` 时必填。同时插入一条 `activity`（`kind='NOTE'`、`deal_id`、`note` 写阶段变化，`actor_type='USER'`）。
9. `createTask(db, session, input)`：`{ title (1～300 字), description?, dueAt?, assigneeUserId?, contactId?, dealId? }`，`kind='TODO'`；`assigneeUserId` 默认本人，必须是本租户在职成员；`contactId`、`dealId` 必须本租户可见。返回新 id。
10. `setTaskStatus(db, session, id, status)`：`OPEN | DONE | CANCELLED`。任务须挂在可见的联系人或商机上，或分配给本人，否则 `not_found`。
11. `addCompanyNote(db, session, companyId, text)`：1～5000 字，插入 `activity`（`kind='NOTE'`、`company_id`、`actor_type='USER'`、`actor_id=本人`）。返回新 id。
12. `listMyTasks(db, session, { status? })`：分配给本人的任务，`OPEN` 默认，按 `due_at` 正序，最多 100 条。首页与客户页侧栏用。

## B. 页面（`apps/admin/src/app/customers/`）

1. `/customers` 列表（Figma D03）：分段标签（全部、活跃、新线索、已成交、沉睡 >90 天，带数量）；关键词搜索（`<search>`，GET）；桌面表格（公司、主要联系人、国家、询盘、成交额、最近互动、标签、查看），手机为卡片列表；分页；“新增客户”按钮打开对话框（公司名必填，可同时填主要联系人）。空状态区分“还没有客户”和“没有符合条件的客户”。
2. `/customers/[id]` 详情（Figma D25）：标题区（公司名、国家、标签、负责人）；统计卡（累计成交、询盘、进行中的商机、待办任务）；往来记录时间线（可加备注）；右侧联系人（可添加）、公司信息（可编辑）、商机（新建、改阶段，流失要填原因）、任务（新建、勾选完成）。只读角色看不到联系方式，也看不到写操作入口。
3. 金额按 `Intl.NumberFormat` 的币种格式显示（最小货币单位换算按币种的小数位）。
4. 文案中英文成对（`customers.*`）。键盘可走完全部操作；手机 390 宽下无横向滚动。

## 测试约束

- 由非实现方编写并锁定，新文件 `apps/admin/tests/adm-crm-customers.test.ts`，用 `@platform/db/testing` 的 `createTestDb`。覆盖 A 节全部条目，含跨租户、只看自己、只读隐藏联系方式、金额与币种规则、商机阶段与流失原因、任务可见性。
- 只在 PGlite 上跑，未在真实 PostgreSQL 上验证。

## C. 安全预审（2026-12-03，security-reviewer，提交 514cdc6）

- 已修：C1（高）只读角色搜索时不再匹配联系人邮箱，避免逐字猜出被隐藏的邮箱（与询盘 C1 同一修法）；C2（中）只看自己时商机按公司判断可见性，公司为空才看联系人，`createDeal` 不许挂属于别家公司的联系人；P3（低）新增客户时联系人失败不再让人重试出重复公司，改为进详情页提示。
- 待所有者定（记录，不阻塞）：C3（低）同租户内邮箱、域名的唯一冲突能让只看自己的业务员知道某买家已是同事的客户；P1 时间线自由文字（备注、询盘标题）可能含联系方式，只读角色能看到；P2 只看自己时公司时间线会列出同事负责的询盘标题；P4 商机负责人、任务执行人可以选只读或财务成员。
- C1、C2 的变异测试待非实现方补（`adm-crm-review.test.ts`）。
