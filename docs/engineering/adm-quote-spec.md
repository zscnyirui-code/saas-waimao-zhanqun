# ADM-QUOTE 商户后台报价页面 · 实现规格

来源：`docs/spec/modules/E1-报价单与形式发票.md`（E1-01、E1-02、E1-04、E1-07、E1-08、E1-09、E1-10、E1-11 的后台部分）；Figma D04「报价与收款」（6:578）、D23「报价单编辑」（11:1849）。
数据表（已存在，不改迁移）：`0610_e1_quote.sql` 的 `quote`、`quote_line`、`quote_version`、`order_lite`、`terms_template`；`payout_account`（只读）。数据库触发器已经守住状态流转、编号分配、发出后冻结、批准人权限（`e_require_member`），应用层先做同样的核对并把数据库报错转成 `AppError`，两层都要在。
不在本任务：AI 预填（E1-03，走 ai-gateway，另开）、PDF 渲染与补登（E1-05，平台工作流）、买家查看页（E1-06，在 storefront）、收款单、对账、退款（E3/E4）、到期自动标“已过期”（系统任务）。

## A. 服务端仓库（`apps/admin/src/server/quotes.ts`，入参带 `Db`）

所有读写经 `apps/admin/src/server/member.ts` 的 `asMember`；租户号、用户号只取会话。错误码：不存在、别的租户、不可见 → `not_found`（读详情返回 `null`）；入参不合法 → `invalid_input`；当前状态不允许 → `invalid_transition`；权限不够 → `forbidden`；唯一冲突 → `conflict`。

0. 权限（`packages/core` 权限矩阵）：
   - 读（列表、详情、统计）与写草稿、修订、转订单、维护条款模板：要 `quote.create` 写权限（所有者、管理员、业务、财务）。编辑、只读角色读也 `forbidden`（矩阵里是 `-`）。
   - 批准并发送、换买家链接：要 `quote.send` 写权限（所有者、管理员；业务需单独授权 `role_grant`）。
   - 只看自己：`SALES` 且 `tenant.sales_sees_own_inquiries_only = true` 时，只能看到、改动自己建的报价（`created_by`）或关联询盘分配给自己的报价；其余等同不存在。建报价时关联的询盘也要对本人可见。
1. `listQuotes(db, session, filter)` → `{ items, total, page, pageSize, counts }`
   - `filter`：`kind?`（`QUOTE | PROFORMA | SAMPLE`）、`status?`（六个状态之一，或 `OPEN` 表示 SENT+VIEWED）、`q?`（编号、买家姓名、公司里不区分大小写包含，最长 100 字）、`page?`（默认 1）、`pageSize?`（默认 20，最大 100）。非法取值 `invalid_input`。
   - 不带 `status` 时不列 `REVISED`（被新版本取代的旧版）。按 `updated_at` 倒序、再按 `id`。
   - `items[i]`：`{ id, kind, number (草稿为 null), revision, status, expired (SENT/VIEWED 且 valid_until 已过), buyerName, buyerCompany, currency, totalMinor, validUntil (Date|null), sentAt (Date|null), updatedAt (Date), orderStatus (null 或订单状态) }`。买家取关联联系人（姓名、所属公司名），没有联系人时取关联询盘的 `buyer_name`、`buyer_company`。
   - `counts`：同一 `kind` 筛选与只看自己约束下，各状态的数量（键为六个状态）。
2. `quoteStats(db, session)` → `{ awaitingView: { count, totals: Money[] }, drafts, acceptedThisMonth: { count, totals: Money[] } }`：`awaitingView` 是 SENT 且未过期；`acceptedThisMonth` 是本月（UTC）`accepted_at` 的；金额按币种汇总（`Money = { currency, amountMinor }`）。
3. `getQuote(db, session, id)` → 详情或 `null`（`id` 不是 uuid 抛 `invalid_input`）。
   - 报价全部业务字段（`kind, number, revision, status, expired, currency, totalMinor, locale, incoterm, incotermPlace, paymentTerms, leadTime, validUntil, packaging, containerLoading, notes, terms, payoutAccountId, inquiryId, contactId, buyerName, buyerCompany, sentAt, firstViewedAt, lastViewedAt, acceptedAt, createdAt, updatedAt`）。
   - `lines`：`{ id, position, kind, productId, description, quantity (字符串，最多 3 位小数), unit, unitPriceMinor (number|null), amountMinor (number|null) }[]`，按 `position`、`created_at`。
   - `history`：同一单据的全部版本 `{ id, revision, status, sentAt }[]`，按 `revision` 正序（草稿首版没有编号时只有自己）。
   - `order`：`{ id, status, carrier, trackingNumber, shippedAt, completedAt, cancelledAt, cancelReason } | null`。
   - `taxHint`：按贸易术语给出进口关税与税费的责任方，`'BUYER' | 'SELLER' | null`（`DDP` 为 `SELLER`，其余术语为 `BUYER`，没填为 `null`）。平台不计算税费（E1-11）。
   - `caps`：`{ canEdit (草稿且有写权限), canSend (草稿且有 quote.send), canRevise (SENT/VIEWED/EXPIRED、有写权限、还没有进行中的修订草稿), canRotateLink (SENT/VIEWED/ACCEPTED 且有 quote.send), canConvert (ACCEPTED、没有订单、有写权限) }`。
4. `createQuote(db, session, input)` → 新 id。`input`：`{ kind, currency (三位大写), inquiryId?, contactId?, locale? (默认 'en'), incoterm?, incotermPlace?, paymentTerms?, leadTime?, validUntil? (Date 或 ISO 串), packaging?, containerLoading?, notes?, termsTemplateId? }`。
   - 文字长度：`incotermPlace` 1～200、`paymentTerms` 1～2000、`leadTime` 1～200、`packaging`、`containerLoading` ≤2000、`notes` ≤5000；去首尾空白，空串当作没填。`incotermPlace` 要有 `incoterm`。
   - `inquiryId`、`contactId` 必须是本租户且本人可见，否则 `invalid_input`；给了询盘没给联系人时用询盘的 `contact_id`。
   - 条款：给了 `termsTemplateId`（本租户、未归档）就拷贝其正文；没给就把同语言的默认模板（`is_default`、未归档）按 `kind`、`title` 顺序拼起来，各段之间空一行；没有就为空。
   - `created_by` 是本人，状态 `DRAFT`。
5. `updateQuote(db, session, id, patch)`：可改 4 里除 `kind` 以外的字段与 `terms`（≤50000）、`payoutAccountId`；`null` 清空（`currency` 不能清空）。只有草稿能改，否则 `invalid_transition`。`payoutAccountId` 只有形式发票可设，且必须是本租户 `ACTIVE` 的收款账户，否则 `invalid_input`。
6. 行项目（只有草稿能改，否则 `invalid_transition`）：
   - `addQuoteLine(db, session, quoteId, line)` → 新行 id。`line`：`{ kind? ('ITEM' 默认 | 'SHIPPING'), productId?, description (1～2000), quantity (正数，字符串或数字，最多 3 位小数，最大 99999999999.999), unit? (1～30), unitPriceMinor? (非负整数或 null) }`。运费行不能带产品。`productId` 必须是本租户的产品。给了单价时 `price_source = 'MANUAL'`。`position` 取现有最大值 + 1，满 200 行抛 `invalid_input`。
   - `updateQuoteLine(db, session, lineId, patch)`：可改上面这些字段，规则同上。
   - `removeQuoteLine(db, session, lineId)`。
   - 总额由数据库按 `round(数量 × 单价)` 累计，应用不写 `total_minor`。
7. `sendQuote(db, session, id)` → `{ number, token }`：要 `quote.send`；只有草稿能发（否则 `invalid_transition`）。发送前核对（不通过抛 `precondition_failed`，消息说明哪一条）：至少一行；每行都有单价；有效期晚于现在；形式发票选了收款账户时该账户 `ACTIVE`。
   - 首版：生成 32 字节随机令牌（base64url），库里只存其 SHA-256；返回令牌供页面展示买家链接（只此一次）。
   - 修订版：上一版若是 SENT/VIEWED，先在同一事务里标为 `REVISED`；新版沿用上一版的令牌哈希，链接不变，返回的 `token` 为 `null`。
   - 同一事务里写 `quote_version`：`document` 是冻结的单据内容（商户名称、单据类型与编号、版本、币种、行项目、总额、贸易术语与地点、付款条款、交期、有效期、包装、装柜、备注、条款、收款账户的户名、开户行、币种与尾号），不含买家的姓名、邮箱、电话。
   - 写 `audit_log`（`action='quote.send'`、`target_type='quote'`、`target_id`、`metadata` 含编号与版本）；有联系人时写一条 `activity`（`kind='QUOTE'`、`quote_id`、`actor_type='USER'`、`note` 写编号）。
8. `reviseQuote(db, session, id)` → 新草稿 id：上一版须是 SENT/VIEWED/EXPIRED（否则 `invalid_transition`），已有进行中的修订草稿抛 `conflict`。拷贝全部业务字段与行项目（含单价）到新草稿，`revises_quote_id` 指向上一版。
9. `rotateQuoteLink(db, session, id)` → 新令牌：要 `quote.send`，状态须是 SENT/VIEWED/ACCEPTED；旧链接立即失效。写 `audit_log`（`quote.rotate_link`）。
10. `deleteDraftQuote(db, session, id)`：只有草稿能删（否则 `invalid_transition`）。
11. `convertQuoteToOrder(db, session, id)` → 订单 id：须 ACCEPTED（否则 `invalid_transition`），已转过抛 `conflict`。
12. `updateOrderStatus(db, session, orderId, input)`：`{ status: 'SHIPPED' | 'COMPLETED' | 'CANCELLED', carrier?, trackingNumber?, cancelReason? }`。生产中 → 已发货（必须有运单号，格式 `^[A-Za-z0-9][A-Za-z0-9 ._/-]{2,63}$`）→ 已完成；生产中 → 已取消（原因 1～1000 必填）。其他流转 `invalid_transition`。订单的可见性跟随报价。
13. 条款模板：`listTermsTemplates(db, session, { locale? })`（未归档，按 `kind`、`title`）；`createTermsTemplate(db, session, { kind, locale, title (1～200), body (1～20000), isDefault? })` → id；`archiveTermsTemplate(db, session, id)`。
14. 选项：`listQuoteOptions(db, session)` → `{ payoutAccounts: { id, label, bankName, currency, last4 }[] (仅 ACTIVE), products: { id, name, modelNo }[] (仅 ACTIVE，最多 500) }`。

## B. 页面（`apps/admin/src/app/quotes/`）

1. `/quotes` 列表（Figma D04）：统计卡（待买家查看、草稿、本月已接受）；类型标签（报价单、形式发票、样品单）；状态筛选与关键词搜索（GET）；桌面表格（编号、买家、金额、有效期、状态、订单、操作），手机卡片；“新建报价单”按钮打开对话框（类型、币种，可选关联询盘）后进入编辑页。D04 里的收款单、对账、退款与争议标签属于 E3/E4，本任务不做。
2. `/quotes/[id]` 编辑与详情（Figma D23）：标题区（编号或“草稿”、买家、版本）；基本信息表单（贸易术语与地点、币种、有效期、付款条款、交期、包装、装柜、备注、条款）；明细表（添加、修改、删除行，自定义行或选产品，运费行）；合计；右栏“发送前检查”（逐条显示通过与否）、收款账户（形式发票）、税费提示（E1-11）、版本历史、订单。按钮：保存草稿、批准并发送（打开确认对话框，确认后显示一次买家链接）、出新版本、换买家链接、转为订单、删除草稿。没有对应权限的按钮不显示。已发出的单据只读。
3. 金额按币种格式显示；数量、单价输入用文本框（`inputmode="decimal"`），服务端换算成最小货币单位。
4. 文案中英文成对（`quotes.*`）。键盘可走完全部操作；手机 390 宽下无横向滚动。

## 测试约束

- 由非实现方编写并锁定，新文件 `apps/admin/tests/adm-quote-quotes.test.ts`，用 `@platform/db/testing` 的 `createTestDb`。覆盖 A 节全部条目，含跨租户、角色权限（编辑、只读被拒，业务无授权不能发送、有授权能发送）、只看自己、编号连续（`QT-YYYY-0001` 起）、发出后冻结、修订流程与链接沿用、令牌只存哈希、发送前核对、订单流转。
- 只在 PGlite 上跑，未在真实 PostgreSQL 上验证。

## C. 安全预审结果（只读子代理，PGlite 实测）

- 已修：
  - C1【中】改币种不换算单价。草稿已有带价行时改币种报 `invalid_transition`；页面动作改用库里的报价币种换算单价，不再信表单字段（`quoteCurrency`）。
  - C3【低】只看自己的业务员从版本历史看到别人那一版。历史查询加了可见性过滤。
  - C5【低】形式发票可挂币种不同的收款账户。发送前检查要求账户币种与报价一致。
  - P2【低】买家链接在没配域名时退回后台域名。改为只给路径。
- 待办（需新测试或迁移，另开任务）：
  - C2【中，存量】`0610_e1_quote.sql` 的 `quote_comment` 买家策略没绑令牌。需改迁移并补跨报价测试（DB 任务）。
  - C4【低】报价挂联系人时的可见性规则与 CRM 不一致。
  - P1【低】收款账户退役后，已发形式发票在后台显示为“未选”。
  - P3【信息】换链接的对话框重开时会再显示同一令牌。
  - P4【低】改收款账户、修订、删草稿、转订单没写审计。
- C1、C3、C5 的回归测试需由非实现方补写（锁定测试不改）。
