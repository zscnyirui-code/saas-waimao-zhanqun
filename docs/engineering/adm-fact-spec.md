# ADM-FACT 商户后台资料与事实页面 · 实现规格

来源：`docs/spec/modules/B2-事实账本.md`（B2-01、B2-03、B2-04、B2-05 的确认部分、B2-07、B2-08、B2-09、B2-11 的查看部分、B2-14）；Figma D10「资料与事实」（8:971）、OT9「事实确认（抽屉）」（23:3313）。
数据表（已存在，不改迁移）：`0001_init.sql` 的 `fact`、`fact_usage`、`source_file`（只读）、`audit_log`；`0340_b2_fact_ledger.sql` 的 `certificate`、`fact_evidence`（只读）以及 `fact_guard` 触发器（确认只能是本人、高风险要证据、已确认冻结、状态机、风险下限）；`product`、`product_variant`（只读，主体名称）；`custom_attribute_def`（只读，自定义属性名）。
不在本任务：资料上传与解析（B1）、一致性检查（平台程序写 `fact_evidence.check_*`）、证书到期定时任务与提醒（B2-10）、发布前校验与声明扫描（B2-12、B2-13）、受影响内容的一键同步（B2-11 的同步部分）、证书图与授权书上传。

## A. 服务端仓库（`apps/admin/src/server/facts.ts`，入参带 `Db`）

所有读写经 `asMember`；租户号、用户号只取会话；错误码同 ADM-QUOTE（`not_found`、`invalid_input`、`invalid_transition`、`precondition_failed`、`forbidden`、`conflict`）。数据库触发器的拒绝：`42501` → `forbidden`，`23514`（含“高风险事实确认前必须有……证据”）→ `precondition_failed`，`23505` → `conflict`，`23503`、`22P02`、`23502` → `invalid_input`。

0. 权限（矩阵 `fact.manage`）：所有者、管理员、编辑写；只读读；业务、财务没有（读写都 `forbidden`）。
1. `listFacts(db, session, filter)` → `{ items, total, page, pageSize, counts }`
   - `filter`：`status?`（`DRAFT | CONFIRMED | EXPIRED | REJECTED | SUPERSEDED`，默认 `DRAFT`）、`subjectType?`（`FACT_SUBJECT_TYPES` 之一）、`subjectId?`（uuid）、`risk?`（`LOW | MEDIUM | HIGH`）、`q?`（属性键、主体名称、文本值里不区分大小写包含，最长 100 字）、`page?`（默认 1）、`pageSize?`（默认 20，最大 100）。非法 `invalid_input`。
   - 排序：`DRAFT` 按风险高到低、置信度低到高（空值最后）、`created_at`、`id`；其他状态按 `updated_at` 倒序、`id`。
   - `items[i]`：`{ id, subject: { type, id, name }, attributeKey, value (带类型标签的对象), unit, status, risk, origin, confidence (0～1 小数或 null), source: { fileId, fileName, page } | null, validUntil (YYYY-MM-DD|null), confirmedAt, hasConflict, updatedAt }`。
     - `subject.name`：产品是“中文名 · 型号”（没型号只有中文名）；变体是“产品中文名 · 变体型号”；证书是“认证种类 证书编号”；公司是 `null`（页面显示“公司”）；品牌、案例、工厂是 `null`。
     - `hasConflict`：同一主体同一属性还有别的 `DRAFT` 或 `CONFIRMED` 事实，且值不同（B2-08）。
   - `counts`：五个状态各自的数量（受 `subjectType`、`subjectId`、`risk`、`q` 约束，不受 `status` 约束）。
2. `getFact(db, session, id)` → 详情或 `null`（非 uuid 抛 `invalid_input`）。
   - 列表项的字段，加 `sourceQuote`、`sourceRegion`、`extractModel`、`confirmedBy: { id, name } | null`、`supersedesId`、`supersededBy (id|null)`、`evidence: { id, kind, fileName|null, certificate: { id, label }|null, checkStatus, note }[]`、`alternatives`（同一主体同一属性的其他 `DRAFT`、`CONFIRMED` 事实 `{ id, value, status, source, confidence }[]`）、`usages: { consumerType, consumerId, jsonPointer }[]`（最多 50 条）、`caps: { canWrite, canConfirm (DRAFT 且有写权限) }`。
3. `createFact(db, session, input)` → id。商户录入（`origin='OWNER_INPUT'`）。
   - `input`：`{ subjectType, subjectId?, attributeKey, value, validUntil?, confirm? }`。`subjectType='COMPANY'` 时不许有 `subjectId`，其他必须有；`PRODUCT`、`VARIANT`、`CERTIFICATE` 的主体必须是本租户的（否则 `invalid_input`）；`attributeKey` 匹配 `^[a-z][a-z0-9_]{1,63}$`；`value` 用 core 的 `parseFactValue` 校验（失败 `invalid_input`）；`validUntil` 是 `YYYY-MM-DD` 的真实日期。
   - `confirm: true` 时当场确认（`confirmed_by` 本人、`confirmed_at` 现在）；已有同主体同属性的已确认事实时，旧的改为 `SUPERSEDED`、新的 `supersedes_id` 指向旧的（同一事务）。高风险的当场确认会被数据库拒绝（`precondition_failed`）。
   - 写 `audit_log`：`action='fact.create'`（确认时再写一条 `fact.confirm`），`target_type='fact'`，`metadata` 含 `attributeKey`、`subjectType`。
4. `updateDraftFact(db, session, id, patch)`：只改 `DRAFT`（否则 `invalid_transition`）；可改 `value`（同上校验）、`validUntil`（`null` 清空）。改了 `value` 的，`audit_log` 记 `fact.correct`（OT9“修改后记录为人工更正”），`metadata` 含旧值与新值。
5. `confirmFact(db, session, id, opts?)`：`opts`：`{ value?, validUntil? }`（先按 4 改，再确认）。
   - 只能确认 `DRAFT`（否则 `invalid_transition`）。
   - 有同主体同属性的已确认事实时，旧的改为 `SUPERSEDED`，新的 `supersedes_id` 指向它。
   - 数据库拒绝原样映射（高风险缺证据 `precondition_failed`、已过期 `precondition_failed`）；拒绝时整个事务回滚，旧事实保持 `CONFIRMED`。
   - 写 `audit_log`：`fact.confirm`，`metadata` 含 `attributeKey`、`supersededId`。
6. `rejectFact(db, session, id, reason?)`：只能拒 `DRAFT`（否则 `invalid_transition`）；`reason` ≤ 500 字，写进 `audit_log`（`fact.reject`）的 `metadata`。
7. `confirmFacts(db, session, ids)` → `{ confirmed: string[], failed: { id, code }[] }`：批量确认（B2-07 桌面表格的批量操作），1～100 个不重复 uuid；逐条在各自的保存点里确认，一条失败不影响其他条。
8. `listSourceFiles(db, session, limit?)` → `{ id, fileName, kind, parseStatus, pageCount, createdAt, factCount, draftCount }[]`：最近上传的资料（默认 5，最大 50），按 `created_at` 倒序。
9. 证书：`listCertificates(db, session)` → `{ id, schemeCode, certNumber, standard, issuer, holderName, holderIsSelf, claimScope, applicableModels, validFrom, validUntil, daysLeft (null 或整数，按 UTC 日期算), factCount }[]`（按到期日升序，没有到期日的在后）；`createCertificate(db, session, input)` → id：`{ schemeCode (^[A-Z0-9][A-Z0-9_]{1,31}$), certNumber (1～100), standard? (≤200), issuer? (≤200), holderName (1～200), holderIsSelf?, claimScope? ('AS_HOLDER' | 'MADE_BY_HOLDER'，默认 MADE_BY_HOLDER), applicableModels? (每个 1～100，最多 50 个), validFrom?, validUntil? }`。持证人不是本公司又没有授权书时选 `AS_HOLDER` 由数据库拒绝（`invalid_input`）；同种类同编号重复 `conflict`；`valid_until` 不晚于 `valid_from` 由数据库拒绝（`invalid_input`）。写 `audit_log`（`certificate.create`）。
10. `exportFactsCsv(db, session, filter)` → 字符串（B2-14）：表头 `id,subject_type,subject,attribute_key,value,status,risk,origin,confirmed_by,confirmed_at,valid_until`；`value` 用 core 的 `formatFactValue`（`en`）；每个单元格按 RFC 4180 加引号转义，以 `= + - @` 开头的单元格前面加 `'`（防公式注入）；最多 5000 行。需要读权限。写 `audit_log`（`fact.export`）。
11. `factStats(db, session)` → `{ draft, confirmed, expired, rejected, expiringSoon (已确认且 30 天内到期), highRiskDraft }`。

## B. 页面（`apps/admin/src/app/facts/`）

1. `/facts`（Figma D10）：标题区（“全部确认（N）”按钮确认当前列表里非高风险的待确认事实；有写权限才有）；左栏“资料进件”（最近资料、解析状态与抽出的候选数；上传入口属于 B1，这里只给说明）；右栏状态标签（待确认、已确认、已过期、已拒绝，带数量）、风险与主体类型筛选、搜索（GET），桌面表格（事实＝主体加属性名、值、来源、置信度、风险、操作：确认、拒绝），手机卡片（确认、跳过）；冲突标记。另一个标签页“证书”（`?view=certificates`）：证书列表（到期天数着色）、登记证书对话框。
2. 事实确认抽屉（Figma OT9，`?fact=<id>` 打开，GET 可分享）：原文出处（文件名、页码、原文片段）、值（可改，改后记为人工更正）、有效期、证据列表与检查结果、同属性的其他候选并排（B2-08）、被引用位置；“拒绝”“确认并下一条（剩余 N）”；高风险缺证据时确认按钮不可用并说明原因。
3. “新增事实”对话框：主体类型、主体（产品下拉）、属性（行业包属性下拉，可填自定义键）、值类型与值、有效期、是否当场确认。
4. 文案中英文成对（`facts.*`）；键盘可走完全部操作；手机 390 宽下无横向滚动。

## 测试约束

- 由非实现方编写并锁定，新文件 `apps/admin/tests/adm-fact-facts.test.ts`，用 `@platform/db/testing` 的 `createTestDb`。覆盖 A 节全部条目，含跨租户、角色（业务、财务无权，只读只读）、确认替代旧值、高风险缺证据被拒、已过期不能确认、批量确认部分失败、冲突标记、CSV 转义与防公式注入、审计记录。
- 只在 PGlite 上跑，未在真实 PostgreSQL 上验证。

## C. 安全预审结果（只读子代理，PGlite 实测）

- 已修：
  - C1【高】行内“确认”按钮的表单不带有效期，动作却传 `validUntil: null`，先把有效期清空再确认，已过期的候选也能确认。现在表单没有该字段就不碰有效期；确认时改已过期候选的有效期报 `precondition_failed`；有效期变更写 `fact.validity` 审计（旧值、新值）。
  - C2【中高】高风险事实有 PASSED 证据后，可以改值或把有效期延后再确认，证据对新值不再成立。现在挂有证据的事实改值、延后或清空有效期报 `invalid_transition`（要改就拒绝后重新录入）；抽屉里这类事实的值只读。
  - C3【中】“全部确认”会把同属性互相冲突的候选一起确认，按排序替商户选了一条。现在批量确认里有竞争候选（同主体同属性另一条值不同的 DRAFT）的记 `conflict`，高风险的记 `precondition_failed`；页面的批量列表也排除冲突项。
  - P1【低】CSV 防公式注入补上制表符、回车开头的单元格。
- 待办：
  - 数据库层把证据检查和值绑定（在 `check_result` 存检查时的值哈希，由 `fact_guard` 比对）。需改迁移，另开任务。
  - P2【低】确认时不核对版本（`updated_at`），可能确认到别的会话刚改过的值。目前界面没有单独改候选的入口。
  - P3【低】`mapDbError` 靠英文报错文本区分 CHECK 约束与触发器拒绝；非英文 `lc_messages` 的真库上错误码会偏。
  - P4【低】批量确认失败的条目不留审计；导出审计没记筛选条件。
- 回归测试由非实现方补写（`apps/admin/tests/adm-fact-review.test.ts`）。
