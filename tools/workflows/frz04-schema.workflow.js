export const meta = {
  name: 'frz04-schema',
  description: '全量建表（FRZ-04）：九个域各一名 Agent 并行写迁移与断言脚本，同时最多三名',
  phases: [{ title: 'Schema', detail: '九组按编号段并行；每组只应用“基线加自己那一段”来验证' }],
}

const GROUPS = [
  {
    key: 'g1', range: '0100-0149', domain: 'A1 A2 A3 A4 A7 J5 · 账户、成员、开通、企业验证、支持、开源组件治理',
    cards: ['A1-注册与登录', 'A2-组织-成员与权限', 'A3-自助开通向导', 'A4-企业验证与信任分级', 'A7-帮助与支持', 'J5-开源组件的选用与治理'],
    owns: ['tenant', 'user_account', 'staff_account', 'membership', 'legal_acceptance', 'onboarding_project', 'checklist_item', 'time_entry'],
    creates: ['session', 'auth_factor', 'invite_code', 'login_event', 'role_grant', 'member_invite', 'support_access_grant', 'onboarding_session', 'onboarding_event', 'kyb_case', 'kyb_document', 'beneficial_owner', 'sanction_screening', 'ticket', 'ticket_message', 'help_article', 'feedback', 'oss_component', 'ext_tenant_map', 'provision_run', 'gateway_key', 'channel_account'],
    notes: `- membership.role 改成六个角色（取值见 packages/core/src/authz.ts 的 ROLES）；staff_account.role 改成 STAFF_ROLES 的取值（旧值 CONSULTANT 映射到 SUPPORT）。
- tenant 加：信任等级 trust_level（T0/T1/T2，默认 T0）、站点状态、免费资源上限（jsonb 或分列，写清楚含义）；已有的 industry_pack、industry_pack_version 保留。
- 登录发生在选定租户之前，没有租户上下文。为认证流程新建一个不能登录的角色 app_auth：只对身份相关的表有最小权限（user_account 的查找与新建、session、auth_factor、login_event 追加、invite_code 与 member_invite 的查验与核销、membership 只能读“当前用户自己的”，用 app_user_id() 限定）。把它授予 app_login_admin、app_login_ops、app_login 以及当前用户（库所有者）：GRANT app_auth TO … WITH INHERIT FALSE, SET TRUE。app_auth 不能读任何业务数据。
- session 存令牌的哈希不存令牌本身；login_event 只增不改。kyb_document、beneficial_owner 属 RESTRICTED：证件号等用 _enc 列。
- support_access_grant：平台员工代入要商户同意、默认只读、限时 2 小时（A2-08）。
- 废弃的 onboarding_project、checklist_item、time_entry 不删，只在注释和登记簿的 note 里标明。`,
  },
  {
    key: 'g2', range: '0150-0199', domain: 'A5 I4 A6 · 钱包与按量计费、计量与成本、通知',
    cards: ['A5-钱包与按量计费', 'I4-计量与成本', 'A6-通知中心'],
    owns: ['usage_record', 'subscription', 'notification', 'notification_binding'],
    creates: ['wallet', 'wallet_ledger', 'topup', 'credit_grant', 'price_list', 'price_item', 'usage_charge', 'hold', 'budget', 'invoice_ref', 'fx_rate', 'refund_request', 'billing_customer_map', 'balance_gate', 'usage_event_outbox', 'notification_pref', 'push_subscription', 'notification_delivery', 'cost_daily'],
    notes: `- 金额单位按 docs/ADR/0006：钱包流水、余额、冻结、预算、消耗用 _micros（钱包币种的百万分之一）；充值、退款同时记支付侧的 _minor 与入账的 _micros；价目与模型成本以美元 micros 计。钱包币种取值见 packages/core/src/money.ts 的 WALLET_CURRENCIES，开户后不可改（用触发器拦）。
- wallet_ledger 只增不改；每条带幂等键（重放不重复扣）。余额不能为负要有数据库层面的保证（并发 50 个任务不透支）：说明你用的办法（例如 balance_gate 上的 CHECK 加行锁）。
- 商户侧的进程只能记消耗、冻结与释放，不能给自己加钱：充值入账、运营补偿、冲正、退款这类“加钱”的分录只有 app_platform 能写（用额外的 RESTRICTIVE 策略或拆表实现，并写断言脚本证明 app_user 写不进去）。
- topup：入账方式 ONLINE / MANUAL；人工入账必须有银行流水号，流水号唯一（同一笔流水入不了两次），记下入账的员工。
- fx_rate 每日一版、留版本；每笔消耗记下所用价目版本与汇率版本。
- subscription 废弃不删，只标注。通知：notification_delivery 记每条通知在各渠道的送达状态；事件类型取值与 packages/core/src/events.ts 里标了 notify 的事件一致（用文本列，不必写死 CHECK）。`,
  },
  {
    key: 'g3', range: '0200-0299', domain: 'H1–H7 · 模型网关、工作流、提示词与评估、检索、护栏、常设授权、经营助手',
    cards: ['H1-模型网关与模型选择', 'H2-工作流', 'H3-提示词与评估', 'H4-检索与知识', 'H5-安全护栏', 'H6-自主度与常设授权', 'H7-经营助手-对话入口'],
    owns: ['model_endpoint', 'model_policy', 'model_call', 'workflow_run', 'workflow_step', 'approval_request', 'knowledge_chunk'],
    creates: ['provider_policy', 'tenant_ai_eligibility', 'model_choice', 'cn_processing_consent', 'prompt_version', 'eval_case', 'eval_run', 'platform_knowledge', 'assistant_thread', 'assistant_message', 'autopilot_grant', 'automation_switch', 'event_outbox'],
    notes: `- model_endpoint：去掉“供应商不得为 Anthropic、OpenAI”的约束；加限制类别（例如 OPEN / RESTRICTED_VENDOR / CN_HOSTED，按 H1 的规则定名并说明）；数据级别在 model_policy 与 model_call 上加 RESTRICTED（取值见 packages/core/src/data-level.ts）。
- model_call 加触发器，实现共用规范第 2 节的硬规则在数据库这一道的防线：按“商户资格 × 端点类别”和“数据级别 × 端点类别”核验（RESTRICTED 数据不能记到任何第三方端点上；没有有效同意书的非公开数据不能记到境内端点上；受限类端点要求该租户对该供应商的资格为 ELIGIBLE）。断言脚本逐条证明。
- tenant_ai_eligibility、autopilot_grant 的状态取值见 packages/core/src/state-machines.ts。autopilot_grant 保存范围、限额、有效期、签署人、签署时间；automation_switch 表达“商户级暂停全部自动化”和“平台级按功能、按行业、按全平台暂停”（H6-04）。
- workflow_run.workflow_key 现在的 CHECK 只允许五个旧键：放开成格式约束（大写字母、数字、下划线），具体有哪些工作流由代码登记。
- event_outbox：领域事件的发件箱（packages/core/src/events.ts 的信封），与业务变更同一事务写入，投递器按序取走；只增不改，另用一列记投递状态或另建投递表，说明取舍。
- 你负责重写 packages/db/tests/sql/0200_baseline_model_admission.sql（基线里旧的“不得为 Anthropic、OpenAI”断言）：按新规则重写，这个文件你可以改。`,
  },
  {
    key: 'g4', range: '0300-0399', domain: 'B1–B7 · 进件与解析、事实账本、企业档案、产品、素材、行业包、术语库',
    cards: ['B1-资料进件与解析', 'B2-事实账本', 'B3-企业与品牌档案', 'B4-产品信息管理', 'B5-素材库', 'B6-行业包-灯饰与小家电全品类', 'B7-术语库与翻译记忆'],
    owns: ['company_profile', 'source_file', 'asset', 'brand', 'product_category', 'product', 'product_asset', 'fact', 'fact_usage', 'glossary_term'],
    creates: ['import_source', 'import_job', 'parse_job', 'parsed_block', 'industry_pack', 'pack_version', 'attribute_def', 'cert_matrix', 'claim_rule', 'certificate', 'fact_evidence', 'product_variant', 'product_copy', 'price_tier', 'brand_voice', 'asset_rendition', 'asset_rights', 'translation_memory'],
    notes: `- fact：主体类型、来源类型、风险等级的取值见 packages/core/src/fact.ts（FACT_SUBJECT_TYPES、FACT_ORIGINS、FACT_RISK_LEVELS）；旧来源 CONSULTANT_INPUT 映射到 OWNER_INPUT。加风险等级列。value 必须带类型标签 t（CHECK value ? 't'）。“同一主体同一属性只能有一条已确认事实”的唯一索引保留。
- 模型不能把事实写成“已确认”：确认必须有确认人和确认时间（已有约束保留）；高风险事实确认前必须有通过一致性检查的证据（fact_evidence），用触发器在数据库里拦，断言脚本证明。
- fact_usage 现在只能指向 site_spec_version：改成能记录页面、帖子、报价、回复对事实的引用（consumer_type + consumer_id + json_pointer），旧列保留为可空。
- source_file 加数据级别（取值见 packages/core/src/data-level.ts，默认 INTERNAL）。asset 的来源加“授权图库”，加权利确认字段；“AI 生成或编辑的素材不能充当实拍或证书”的约束保留。
- 行业包是平台数据（商户可读）；attribute_def 既有行业包里的，也有租户自定义的（租户自定义的那部分要按租户隔离，说明你的做法：一张表两类行，或拆两张表）。
- certificate：编号、标准、发证机构、适用型号、有效期、持证人；与证书类事实的关系说明清楚。`,
  },
  {
    key: 'g5', range: '0400-0499', domain: 'C1–C10 · 站点、页面、编辑器、发布与质检、托管、域名',
    cards: ['C1-站点配置与组件库', 'C2-AI-建站', 'C3-可视化编辑器', 'C4-AI-对话改站', 'C5-多语言与本地化', 'C6-发布-版本与自动质检', 'C7-买家站点渲染与托管', 'C8-域名与证书', 'C9-搜索与-AI-搜索可见性', 'C10-合规组件与法律页面'],
    owns: ['site', 'site_spec_version', 'site_release', 'site_domain', 'mail_dns_setup'],
    creates: ['page', 'page_version', 'theme', 'component_registry', 'edit_lock', 'ai_edit_request', 'redirect', 'qa_report', 'qa_finding', 'release_artifact', 'domain_check', 'translation_status', 'edge_route'],
    notes: `- site：语言数上限放开；语言取值见 packages/core/src/locale.ts 的 SITE_LOCALES；加站点设置（jsonb，结构见 packages/sitespec/src/site.ts）。
- site_spec_version 拆成 page 与 page_version：page 保存路由、类型（取值见 packages/sitespec/src/page.ts 的 PAGE_TYPES）、状态（见 packages/core/src/state-machines.ts 的 pageMachine）、当前草稿；page_version 保存每次保存的各语言数据（jsonb，结构见 packages/sitespec/src/page.ts 的 pageDocumentSchema）、作者类型（AI / USER / SYSTEM）、锁定的区块。site_spec_version 废弃不删。
- site_release：“顾问质检人”改为“质检报告编号”（指向 qa_report），加发布人与变更摘要；状态取值见 releaseMachine；“同一站点只有一个 LIVE”的唯一索引保留；发布版本不可变（上线后内容列不许改，用触发器拦）。原来“发布只能引用已批准的 SiteSpec 版本”的触发器要改成新结构下的等价规则（发布必须有通过的质检报告）。
- site_domain 状态取值见 domainMachine。
- edge_route：买家打开站点时还没有租户上下文，要按域名查“域名 → 租户、站点、当前发布版本、状态”。建一张平台表 edge_route（主键是域名），由发布与域名流程维护；买家端角色 app_public 只能读它（登记簿 public_read 为真）。它是线上 KV 的本机等价物。
- 买家端 app_public 还要能读“已上线版本”的必要元数据（按 tenant_id = app_tenant_id() 且状态为 LIVE 限定）。
- 你负责重写 packages/db/tests/sql/0400_baseline_site_locales.sql（旧的“最多两种语言”断言）：按新规则重写，这个文件你可以改。`,
  },
  {
    key: 'g6', range: '0500-0599', domain: 'D1–D5 · 询盘入口、收件箱、回复与邮件通道、客户与线索、站点 AI 客服',
    cards: ['D1-询盘入口', 'D2-询盘收件箱', 'D3-回复助手与邮件通道', 'D4-客户与线索', 'D5-站点-AI-客服'],
    owns: ['inquiry', 'inquiry_event'],
    creates: ['inquiry_item', 'inquiry_attachment', 'reply_draft', 'outbound_message', 'suppression_list', 'conversation', 'message', 'contact', 'company', 'deal', 'task', 'activity'],
    notes: `- inquiry.status 改成 packages/core/src/state-machines.ts 的 inquiryMachine 的取值（旧值映射：TRIAGED、REPLIED → IN_PROGRESS，FOLLOW_UP → NEGOTIATING）。
- 买家提交询盘走买家端角色 app_public：只给 INSERT，而且只给必要的列（列级授权）；策略限定 tenant_id = app_tenant_id()，并且买家端不能自己写状态、评分、负责人这些内部字段（断言脚本证明）。买家端读不到任何询盘。
- 幂等：同一渠道同一外部消息编号只入库一次（已有唯一键保留）；表单重复提交要有去重键。
- 个人数据列在 COMMENT ON COLUMN 里标 PII；垃圾询盘 30 天、正常询盘默认 12 个月的清理依据列（pii_purge_after 已有，保留）。
- 模块卡 D5 写的是 chat_session / chat_message，方案第 6 节写的是 conversation / message：只建一套，用 conversation / message，说明它如何同时服务站点聊天窗和多渠道会话。channel_account 在别的组（A 域），你只留列不建外键。
- suppression_list：退订与拒收，按租户；outbound_message 发出前要查它（给出可用的唯一键或索引）。outbound_message 带幂等键。
- 模块卡里说“业务角色只能看分配给自己的询盘（开启该设置时）”：这是应用层按权限矩阵做的，数据库只做租户隔离；不要把角色逻辑写进行级安全。`,
  },
  {
    key: 'g7', range: '0600-0699', domain: 'E1–E4 · 报价、支付机构连接、收款单、对账退款争议',
    cards: ['E1-报价单与形式发票', 'E2-支付机构连接', 'E3-收款单与里程碑', 'E4-对账-退款与争议'],
    owns: [],
    creates: ['quote', 'quote_line', 'quote_version', 'order_lite', 'terms_template', 'psp_connection', 'psp_capability', 'payout_account', 'payment_plan', 'payment_request', 'payment_event', 'bank_transfer_claim', 'ledger_entry', 'refund', 'dispute', 'payment_link'],
    notes: `- 平台不碰钱，也不碰卡号：任何表都不许有卡号、有效期、安全码之类的列；payment_event 只存支付机构的事件编号、类型、金额、状态与经过筛选的载荷。写一条断言：全库没有名字像卡号的列。
- 金额用 _minor 加 currency（经过支付机构的钱）。报价行的单价、数量、合计要能精确复算（合计由约束或生成列保证一致）。
- quote、payment_request 的状态取值见 packages/core/src/state-machines.ts（quoteMachine、paymentRequestMachine）。
- payment_event 只增不改，唯一键防重放（同一支付机构同一事件编号只入库一次：同一回调重放 10 次，账目只变一次）；ledger_entry 只增不改，流水里没有佣金这一项。
- psp_connection 记下走哪个适配器（Hyperswitch 上的 PayPal，或 Airwallex 直连）；凭据用 _enc 列，属 RESTRICTED。payout_account 的改动要留痕（改收款账户是 L0 动作）。
- 买家通过带签名的链接查看报价、付款：买家端角色 app_public 可以读“已发送之后”的报价和对应的收款请求的必要列（按 tenant_id = app_tenant_id() 且状态限定），并能把报价标记为已查看、已接受（只允许这两种状态变化，用策略加触发器限定）。公开访问用的令牌存哈希。
- inquiry、contact 在别的组（D 域）：只留列不建外键，报到 deferred_fks 里。`,
  },
  {
    key: 'g8', range: '0700-0799', domain: 'F1–F4 · 社媒账号连接、内容计划、自动发布与闸门、媒体制作',
    cards: ['F1-社媒账号连接', 'F2-内容计划', 'F3-自动发布与闸门', 'F4-媒体制作'],
    owns: [],
    creates: ['social_connection', 'social_account', 'content_plan', 'social_post', 'gate_result', 'post_attempt', 'media_template', 'render_job', 'video_job'],
    notes: `- social_post 的状态取值见 packages/core/src/state-machines.ts 的 postMachine。每条帖子记下所依据的常设授权编号（autopilot_grant 在 H 域，只留列不建外键）。
- gate_result：七道闸门每道一条结果（哪道闸门、通过与否、原因、规则版本），只增不改。帖子没有“七道闸门全过”的记录就不能进入 GATE_PASSED 之后的状态：用触发器在数据库里拦，断言脚本证明。
- post_attempt：每次发布尝试，带幂等键（同一帖子同一平台不会发两次）；聚合商返回的外部编号唯一。
- 社媒令牌属 RESTRICTED：用 _enc 列。撤销授权后 1 分钟内不再发帖是应用层的事，数据库提供按授权查排队帖子的索引。
- media_template 是平台数据还是租户数据按模块卡判断并说明；render_job、video_job 带成本列（_micros）和幂等键。素材 asset 在 B 域：只留列不建外键。`,
  },
  {
    key: 'g9', range: '0800-0949', domain: 'G1–G4、I1–I7 · 站点统计与洞察、平台运营、信任与安全、审计、合规、可观测性、官网',
    cards: ['G1-站点统计', 'G2-询盘漏斗与归因', 'G3-社媒效果回流', 'G4-经营周报', 'I1-平台运营台', 'I2-信任与安全', 'I3-审计日志', 'I5-合规运营', 'I6-可观测性-备份与安全工程', 'I7-平台官网与获客'],
    owns: ['audit_log'],
    creates: ['analytics_event', 'analytics_daily', 'abuse_report', 'ops_queue_item', 'staff_action', 'feature_flag'],
    notes: `- G 域用 0800–0899，I 域用 0900–0949。
- analytics_event 按月分区（声明式分区，按时间范围）；给出建下个月分区的函数，并预建当前月和后两个月；买家站点默认无 Cookie，不存 IP 明文、不存能识别个人的标识。买家端角色 app_public 只能 INSERT 事件（列级授权，限定租户）。分区表的行级安全与登记要过全库不变量测试（子分区不单独登记）。
- analytics_daily 是汇总表，商户只读。
- audit_log（基线表，归你）：actor_type 的取值放宽到 packages/core/src/events.ts 的 ACTOR_TYPES（加 BUYER、PROVIDER）；保持只增不改；补 TRUNCATE 也拦住（用 app_make_append_only）。运营台跨租户访问的审计：app_platform 写入时带上 app_staff_id() 与 app_access_reason()（提供一个记录用的函数或默认值，并说明）。
- staff_action：运营台每个写操作必须填原因；高危动作要第二个人复核或延时生效（I1-08），表里要能表达“待复核 / 已生效 / 已撤销”。ops_queue_item 表达五个队列（企业验证例外、支付风控复核、内容与滥用举报、工单、账单争议）。
- feature_flag：按租户、按比例、按行业开启。
- I5 合规运营、I6、I7 模块卡里如果列出了上面没有的表（例如数据导出与删除请求、子处理方清单、保留期限配置、状态页事件、官网线索），按卡补上。`,
  },
]

const COMMON = `你负责为这个多租户 SaaS 的一个业务域写数据库迁移脚本和配套的 SQL 断言脚本（任务 FRZ-04 的一部分）。全程用简体中文写注释和说明。

## 先读（按这个顺序，读完再动手）
1. /Users/shao/外贸站群/docs/DATABASE.md —— 建表约定、身份、迁移编号规则。**这是你的规矩，逐条照做。**
2. /Users/shao/外贸站群/packages/db/migrations/ 下的 0001 到 0006 —— 基线表、行级安全、保护函数（app_secure_tenant_table 等）、登记簿 table_registry。
3. /Users/shao/外贸站群/packages/db/tests/sql/0001_baseline_rls_and_constraints.sql —— 断言脚本的写法。
4. /Users/shao/外贸站群/docs/spec/00-共用规范.md 第 4 节（数据模型变更）和 5.1、5.2、5.5。
5. 你这个域的模块卡（下面列出），在 /Users/shao/外贸站群/docs/spec/modules/ 下。每张卡的“功能点”“数据”“验收”都要读：表结构要能支撑每一个本轮功能点（期为 R1、R2 的）。
6. 提到的 packages/core、packages/sitespec 源文件 —— 状态、角色、枚举的取值以它们为准，你的 CHECK 约束要和它们逐字一致。

## 产出
- 迁移文件：/Users/shao/外贸站群/packages/db/migrations/<编号>_<名称>.sql，编号只能用你的编号段。可以按主题拆成几个文件（例如每个模块一个），文件名小写字母、数字、下划线。
- 断言脚本：/Users/shao/外贸站群/packages/db/tests/sql/<同编号>_<名称>.sql，每个迁移文件配一个。至少证明：跨租户读不到、写不进；关键约束（状态取值、金额非负、唯一键防重放、只增不改、触发器规则）；买家端角色的权限范围（如果你给了的话）。
- 模块卡“数据”一栏和共用规范第 4 节列出的、属于你这个域的表都要有；名字两处不一致时选一个并说明。基线里归你的表，按规格用 ALTER 改到位。

## 必须遵守
- 只在你的编号段里新建文件。不要改别人的文件：不改 0001–0006，不改 packages/db/src、packages/db/tests/*.test.ts，不改别的编号段的文件。（下面特别说明允许你重写的文件除外。）
- 迁移由**不带超级权限的库所有者**执行：不要用需要超级用户的语句。不要写任何事务控制语句（BEGIN、COMMIT、END; 作为独立语句、SAVEPOINT 等）；函数体一律用 $$ … $$。
- 每张新表：调保护函数（不手写 ENABLE ROW LEVEL SECURITY 与基本策略）、在同一个迁移里登记到 table_registry、写 COMMENT ON TABLE（开头带模块编号）。租户表之间的外键一律带 tenant_id。
- **外键只能指向基线表和你自己编号段里的表。**要引用别的域的新表时：只建列（和索引），不建外键，把它报到结果的 deferred_fks 里，由集成时统一加。
- 给基线表加列：必须可空或带默认值，让基线断言脚本（tests/sql/0001_…sql）照常通过。改 CHECK 约束的取值时：先 UPDATE 把旧值映射成新值，再换约束（约束名用 pg_constraint 查实际的名字，不要猜）。
- 时间一律 timestamptz；不用 real、double precision、money；金额列以 _minor 或 _micros 结尾且为 bigint；高敏字段以 _enc 结尾（bytea）；个人数据列标 PII。
- 幂等键、只增不改、状态约束这三样，凡是规格要求的地方都要落到数据库约束上，并在断言脚本里证明。
- 不要臆造规格里没有的业务功能；也不要因为“以后可能用”就加表加列。拿不准的列在结果的 open_questions 里提出来。

## 现场接续（重要）
这个任务上一轮被模型用量上限打断过。你的编号段里可能已经有上一轮留下的迁移文件和断言脚本（例如 0100–0140、0150–0152、0200–0205 这些段里已有文件）。
- 先列出你编号段里已有的文件，逐个读、逐个跑验证命令。能用的保留并在它的基础上继续；有错的就地改好。不要整段删掉重写，也不要碰别的编号段。
- 然后对照模块卡补齐还没写的部分。结果里的 files 列出你编号段里最终的全部文件（包括上一轮留下、你确认保留的）。
- 别的组正在同时往它们自己的编号段写文件，你跑全库测试时如果看到别的段的文件出错，不用管（验证命令只应用基线加你这一段）。

## 怎么验证（必须跑通）
cd /Users/shao/外贸站群/packages/db && PLATFORM_DB_ONLY_RANGE=<你的编号段> ./node_modules/.bin/vitest run
它只应用“基线加你这一段”的迁移，跑全库不变量测试（每张表都登记、都强制行级安全、策略限定租户、外键带 tenant_id、买家端权限范围、没有浮点金额、没有不带时区的时间等）和你的断言脚本。全部通过才算完成。
- 不要用 pnpm exec（会尝试联网）。stderr 里的 “failed to copy trust settings” 是沙盒噪声，忽略。
- 小步推进：先写一个文件、跑通，再写下一个。不要一口气生成全部 SQL 再调试，也不要做很长的思考。
- 调试时可以用临时脚本（放在 $TMPDIR 下）直接起 PGlite 试验，参考 /Users/shao/外贸站群/packages/db/src/testing.ts 的 createTestDb。

## 结果
用结构化输出返回：files、tables（每张表：名字、TENANT 或 PLATFORM、模块、是否只增不改、是否对买家端开放）、altered_baseline（改了哪些基线表、怎么改的）、deferred_fks（要由集成时加的跨域外键：from_table、from_columns、to_table、to_columns、on_delete、说明）、state_columns（每个状态列的表、列、取值，以及对应 packages/core 的哪个状态机，没有对应的写“无”）、new_roles（如果新建了数据库角色）、open_questions、test_summary（最后一次运行的通过与失败数）。`

const SCHEMA = {
  type: 'object',
  required: ['files', 'tables', 'altered_baseline', 'deferred_fks', 'state_columns', 'open_questions', 'test_summary'],
  properties: {
    files: { type: 'array', items: { type: 'string' } },
    tables: {
      type: 'array',
      items: {
        type: 'object',
        required: ['name', 'kind', 'module'],
        properties: { name: { type: 'string' }, kind: { type: 'string', enum: ['TENANT', 'PLATFORM'] }, module: { type: 'string' }, append_only: { type: 'boolean' }, public_read: { type: 'boolean' }, purpose: { type: 'string' } },
      },
    },
    altered_baseline: { type: 'array', items: { type: 'object', required: ['table', 'change'], properties: { table: { type: 'string' }, change: { type: 'string' } } } },
    deferred_fks: {
      type: 'array',
      items: {
        type: 'object',
        required: ['from_table', 'from_columns', 'to_table', 'to_columns'],
        properties: { from_table: { type: 'string' }, from_columns: { type: 'array', items: { type: 'string' } }, to_table: { type: 'string' }, to_columns: { type: 'array', items: { type: 'string' } }, on_delete: { type: 'string' }, note: { type: 'string' } },
      },
    },
    state_columns: { type: 'array', items: { type: 'object', required: ['table', 'column', 'values'], properties: { table: { type: 'string' }, column: { type: 'string' }, values: { type: 'array', items: { type: 'string' } }, machine: { type: 'string' } } } },
    new_roles: { type: 'array', items: { type: 'string' } },
    open_questions: { type: 'array', items: { type: 'string' } },
    test_summary: { type: 'object', required: ['passed', 'failed'], properties: { passed: { type: 'integer' }, failed: { type: 'integer' }, command: { type: 'string' } } },
    notes: { type: 'string' },
  },
}

const promptFor = (g) => `${COMMON}

## 你的域：${g.domain}
- 编号段：${g.range}（文件编号从 ${g.range.slice(0, 4)} 开始）
- 模块卡：${g.cards.map((c) => `${c}.md`).join('、')}
- 基线里归你改的表：${g.owns.length ? g.owns.join('、') : '（没有）'}。别的基线表不要改；需要别的域的基线表加列时，写进 open_questions。
- 至少要新建的表：${g.creates.join('、')}（模块卡里另有要求的照卡补上）

## 这个域的特别要求
${g.notes}`

phase('Schema')
const results = new Array(GROUPS.length).fill(null)
const LANES = 3
await parallel(
  Array.from({ length: LANES }, (_, lane) => async () => {
    for (let i = lane; i < GROUPS.length; i += LANES) {
      const g = GROUPS[i]
      log(`开始 ${g.key}（${g.range}）：${g.domain}`)
      const r = await agent(promptFor(g), { label: `schema:${g.key}:${g.range}`, phase: 'Schema', schema: SCHEMA, model: 'claude-opus-5-5', effort: 'medium' })
      results[i] = r ? { key: g.key, range: g.range, ...r } : { key: g.key, range: g.range, failed: true }
      log(`完成 ${g.key}：${r ? `${r.tables.length} 张表，测试 ${r.test_summary.passed} 过 ${r.test_summary.failed} 败` : '失败'}`)
    }
  }),
)
return { groups: results }
