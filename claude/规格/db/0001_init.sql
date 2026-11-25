-- =====================================================================
-- 外贸 AI 建站平台 · 首期数据模型  0001_init.sql
-- PostgreSQL 16。规范来源：本文件（Prisma / Drizzle 用 db pull 反向生成）。
-- 约定：
--   * 所有租户数据表都有 tenant_id，并由 0002_rls.sql 启用行级安全。
--   * 租户内外键一律写成 (tenant_id, xxx_id) → 父表 (tenant_id, id)，
--     数据库层面就不可能引用别的租户的数据。
--   * 枚举用 text + CHECK，便于以后迁移；金额用最小货币单位（bigint）。
--   * AI 成本用 micros（1 美元 = 1,000,000）。
-- =====================================================================
BEGIN;

-- ---------- 会话上下文：应用在每个事务开头 SET LOCAL ----------
CREATE FUNCTION app_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.tenant_id', true), '')::uuid
$$;
CREATE FUNCTION app_user_id() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.user_id', true), '')::uuid
$$;

-- =====================================================================
-- 1. 租户、身份、权限
-- =====================================================================
CREATE TABLE tenant (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug                  text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]{3,40}$'),
  legal_name            text NOT NULL,
  display_name_zh       text NOT NULL,
  country               char(2) NOT NULL CHECK (country ~ '^[A-Z]{2}$'),   -- 商户所在国：VN / MY / SG ...
  data_region           text NOT NULL DEFAULT 'SG' CHECK (data_region IN ('SG','VN')), -- 预留按租户迁移到越南
  admin_locales         text[] NOT NULL DEFAULT ARRAY['zh-CN','en'],
  industry_pack         text NOT NULL,            -- 行业包代码，定义在代码仓库 packages/industry-packs
  industry_pack_version text NOT NULL,
  status                text NOT NULL DEFAULT 'ONBOARDING'
                        CHECK (status IN ('ONBOARDING','ACTIVE','SUSPENDED','CLOSED')),
  kyc_verified_at       timestamptz,              -- 商户主体核验（防止被用来建诈骗网站）
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CHECK (admin_locales <@ ARRAY['zh-CN','en','vi']::text[])
);

CREATE TABLE user_account (                      -- 全局身份；一个人可属于多个租户
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email            text,
  phone            text CHECK (phone ~ '^\+[0-9]{6,15}$'),
  display_name     text NOT NULL,
  preferred_locale text NOT NULL DEFAULT 'zh-CN' CHECK (preferred_locale IN ('zh-CN','en','vi')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (email IS NOT NULL OR phone IS NOT NULL)
);
CREATE UNIQUE INDEX user_account_email_uq ON user_account (lower(email)) WHERE email IS NOT NULL;
CREATE UNIQUE INDEX user_account_phone_uq ON user_account (phone) WHERE phone IS NOT NULL;

CREATE TABLE staff_account (                     -- 平台员工（顾问、平台管理员）；只有 app_platform 角色可见
  user_id    uuid PRIMARY KEY REFERENCES user_account(id) ON DELETE CASCADE,
  role       text NOT NULL CHECK (role IN ('CONSULTANT','PLATFORM_ADMIN','SUPPORT')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE membership (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES user_account(id) ON DELETE CASCADE,
  role       text NOT NULL CHECK (role IN ('OWNER','ADMIN','SALES','VIEWER')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, user_id),
  UNIQUE (tenant_id, id)
);

CREATE TABLE legal_acceptance (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  doc_type    text NOT NULL CHECK (doc_type IN ('TERMS','DPA','PRIVACY','AI_NOTICE')),
  doc_version text NOT NULL,
  accepted_by uuid NOT NULL REFERENCES user_account(id),
  accepted_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, doc_type, doc_version)
);

-- =====================================================================
-- 2. C1 资料进件与事实账本
-- =====================================================================
CREATE TABLE company_profile (
  tenant_id       uuid PRIMARY KEY REFERENCES tenant(id) ON DELETE CASCADE,
  business_models text[] NOT NULL DEFAULT '{}'
                  CHECK (business_models <@ ARRAY['OEM','ODM','OWN_BRAND','WHOLESALE','TRADING','SERVICE']::text[]),
  target_markets  text[] NOT NULL DEFAULT '{}',   -- ISO 国家代码
  intro_zh        text,                            -- 老板口述的简介（原文），对外内容以事实账本为准
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE source_file (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('PDF','IMAGE','SPREADSHEET','DOCUMENT','WEBPAGE','VIDEO','OTHER')),
  file_name    text NOT NULL,
  mime_type    text NOT NULL,
  size_bytes   bigint NOT NULL CHECK (size_bytes >= 0),
  sha256       char(64) NOT NULL,
  storage_key  text NOT NULL,
  source_url   text,                                -- kind = WEBPAGE 时的旧网站地址
  page_count   int CHECK (page_count > 0),
  parse_status text NOT NULL DEFAULT 'PENDING' CHECK (parse_status IN ('PENDING','PROCESSING','DONE','FAILED')),
  parse_error  text,
  uploaded_by  uuid REFERENCES user_account(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, sha256),                       -- 同一文件不重复入库
  UNIQUE (tenant_id, id)
);

CREATE TABLE asset (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  kind                 text NOT NULL CHECK (kind IN ('IMAGE','VIDEO','DOCUMENT')),
  origin               text NOT NULL CHECK (origin IN ('UPLOADED','AI_GENERATED','AI_EDITED')),
  storage_key          text NOT NULL,
  mime_type            text NOT NULL,
  size_bytes           bigint NOT NULL CHECK (size_bytes >= 0),
  sha256               char(64) NOT NULL,
  width                int, height int, duration_sec numeric(10,2),
  ai_model             text,                        -- AI 生成或编辑时必填
  ai_provider_code     text,
  provenance           jsonb,                       -- 生成参数、来源素材、写入文件的标识元数据
  is_factual_depiction boolean NOT NULL DEFAULT false, -- 工厂实拍、证书、检测报告等“证据类”素材
  rights_note          text,
  tags                 text[] NOT NULL DEFAULT '{}',
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK (origin = 'UPLOADED' OR ai_model IS NOT NULL),
  CHECK (NOT (is_factual_depiction AND origin <> 'UPLOADED'))  -- AI 生成或编辑的素材不能充当实拍或证书
);

CREATE TABLE brand (
  tenant_id     uuid PRIMARY KEY REFERENCES tenant(id) ON DELETE CASCADE,
  logo_asset_id uuid,
  design_tokens jsonb NOT NULL DEFAULT '{}',        -- 颜色、字体、圆角等 Design Token
  tone          text CHECK (tone IN ('INDUSTRIAL','PREMIUM','FRIENDLY','TECHNICAL')),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, logo_asset_id) REFERENCES asset (tenant_id, id)
);

CREATE TABLE product_category (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  parent_id  uuid,
  name_zh    text NOT NULL,
  slug       text NOT NULL CHECK (slug ~ '^[a-z0-9-]+$'),
  sort_order int NOT NULL DEFAULT 0,
  UNIQUE (tenant_id, slug),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES product_category (tenant_id, id)
);

CREATE TABLE product (                             -- 只存身份与状态；参数全部在 fact 表
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  category_id uuid,
  sku         text,
  model_no    text,
  name_zh     text NOT NULL,
  slug        text NOT NULL CHECK (slug ~ '^[a-z0-9-]+$'),
  status      text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','ACTIVE','DISCONTINUED')),
  sort_order  int NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, slug),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, category_id) REFERENCES product_category (tenant_id, id)
);
CREATE UNIQUE INDEX product_sku_uq ON product (tenant_id, sku) WHERE sku IS NOT NULL;

CREATE TABLE product_asset (
  tenant_id  uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  product_id uuid NOT NULL,
  asset_id   uuid NOT NULL,
  role       text NOT NULL CHECK (role IN ('MAIN','GALLERY','DATASHEET','CERTIFICATE')),
  sort_order int NOT NULL DEFAULT 0,
  PRIMARY KEY (product_id, asset_id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, asset_id)   REFERENCES asset   (tenant_id, id) ON DELETE CASCADE
);

-- 事实账本：每一个对外可见的事实都带出处；只有 CONFIRMED 才能被发布
CREATE TABLE fact (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  subject_type   text NOT NULL CHECK (subject_type IN ('COMPANY','PRODUCT','CERTIFICATE','CASE','FACTORY')),
  subject_id     uuid,                              -- COMPANY 为空；其余指向对应主体（应用层校验存在性）
  attribute_key  text NOT NULL CHECK (attribute_key ~ '^[a-z][a-z0-9_]{1,63}$'), -- 行业包属性字典中的键
  value          jsonb NOT NULL,                    -- {"n":1500} / {"text":"…","lang":"zh-CN"} / {"min":1,"max":5} / {"list":[…]}
  unit           text,
  origin         text NOT NULL CHECK (origin IN ('EXTRACTED','OWNER_INPUT','CONSULTANT_INPUT')),
  source_file_id uuid,
  source_page    int CHECK (source_page > 0),
  source_region  jsonb,                             -- 页面内坐标框，便于高亮原文
  source_quote   text,                              -- 原文片段
  extract_model  text,
  prompt_version text,
  confidence     numeric(4,3) CHECK (confidence BETWEEN 0 AND 1),
  status         text NOT NULL DEFAULT 'DRAFT'
                 CHECK (status IN ('DRAFT','CONFIRMED','REJECTED','EXPIRED','SUPERSEDED')),
  confirmed_by   uuid REFERENCES user_account(id),
  confirmed_at   timestamptz,
  valid_until    date,                              -- 证书有效期等；到期由定时任务改为 EXPIRED
  supersedes_id  uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, source_file_id) REFERENCES source_file (tenant_id, id),
  FOREIGN KEY (tenant_id, supersedes_id)  REFERENCES fact (tenant_id, id),
  CHECK ((subject_type = 'COMPANY') = (subject_id IS NULL)),
  CHECK (origin <> 'EXTRACTED' OR source_file_id IS NOT NULL),           -- 抽取的事实必须有出处
  CHECK (status <> 'CONFIRMED' OR (confirmed_by IS NOT NULL AND confirmed_at IS NOT NULL))
);
-- 同一主体的同一属性，同时只能有一个已确认值
CREATE UNIQUE INDEX fact_one_confirmed ON fact
  (tenant_id, subject_type, coalesce(subject_id, '00000000-0000-0000-0000-000000000000'::uuid), attribute_key)
  WHERE status = 'CONFIRMED';
CREATE INDEX fact_lookup ON fact (tenant_id, subject_type, subject_id, attribute_key);
CREATE INDEX fact_review_queue ON fact (tenant_id, status, confidence) WHERE status = 'DRAFT';
CREATE INDEX fact_expiring ON fact (valid_until) WHERE status = 'CONFIRMED' AND valid_until IS NOT NULL;

-- =====================================================================
-- 3. C2 网站生成与发布 / C3 域名与邮箱
-- =====================================================================
CREATE TABLE site (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL UNIQUE REFERENCES tenant(id) ON DELETE CASCADE, -- 一个品牌一个主站
  default_locale     text NOT NULL DEFAULT 'en',
  locales            text[] NOT NULL DEFAULT ARRAY['en'],
  status             text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','LIVE','SUSPENDED')),
  current_release_id uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK (default_locale = ANY (locales)),
  CHECK (cardinality(locales) BETWEEN 1 AND 2),    -- 首期：英文 + 最多 1 门小语种
  CHECK (locales <@ ARRAY['en','vi','ms','th','id','ar','es','fr','de','ru','pt','ja','ko']::text[])
);

CREATE TABLE site_spec_version (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  site_id        uuid NOT NULL,
  version        int NOT NULL CHECK (version > 0),
  schema_version text NOT NULL,                     -- SiteSpec JSON Schema 版本
  spec           jsonb NOT NULL,
  parent_id      uuid,
  patch          jsonb,                             -- 相对 parent 的 JSON Patch（RFC 6902）
  author_type    text NOT NULL CHECK (author_type IN ('AI','OWNER','CONSULTANT','SYSTEM')),
  author_id      uuid REFERENCES user_account(id),
  change_note_zh text,
  status         text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','PENDING_APPROVAL','APPROVED','REJECTED')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (site_id, version),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, site_id)   REFERENCES site (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, parent_id) REFERENCES site_spec_version (tenant_id, id),
  CHECK ((parent_id IS NULL) = (patch IS NULL))
);

CREATE TABLE site_release (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  site_id         uuid NOT NULL,
  spec_version_id uuid NOT NULL,
  status          text NOT NULL DEFAULT 'BUILDING'
                  CHECK (status IN ('BUILDING','READY','LIVE','SUPERSEDED','FAILED')),
  storage_prefix  text,                             -- 静态快照在对象存储中的前缀
  fact_check      jsonb,                            -- 发布前事实校验报告
  qa_passed_by    uuid REFERENCES user_account(id), -- 首次上线必须有顾问质检
  published_by    uuid REFERENCES user_account(id),
  published_at    timestamptz,
  rollback_of_id  uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, site_id)         REFERENCES site (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, spec_version_id) REFERENCES site_spec_version (tenant_id, id),
  FOREIGN KEY (tenant_id, rollback_of_id)  REFERENCES site_release (tenant_id, id),
  CHECK (status NOT IN ('READY','LIVE') OR fact_check IS NOT NULL)
);
CREATE UNIQUE INDEX site_release_one_live ON site_release (site_id) WHERE status = 'LIVE';
ALTER TABLE site ADD FOREIGN KEY (tenant_id, current_release_id) REFERENCES site_release (tenant_id, id);

-- 发布只能引用已批准的 SiteSpec 版本
CREATE FUNCTION trg_release_requires_approved_spec() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM site_spec_version v
                 WHERE v.id = NEW.spec_version_id AND v.status = 'APPROVED') THEN
    RAISE EXCEPTION 'site_release must reference an APPROVED site_spec_version';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER release_requires_approved_spec
  BEFORE INSERT OR UPDATE OF spec_version_id ON site_release
  FOR EACH ROW EXECUTE FUNCTION trg_release_requires_approved_spec();

-- 哪个 SiteSpec 版本的哪个位置引用了哪条事实；事实变更时据此标记受影响页面
CREATE TABLE fact_usage (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  fact_id         uuid NOT NULL,
  spec_version_id uuid NOT NULL,
  json_pointer    text NOT NULL,                    -- RFC 6901，例如 /pages/3/sections/2/props/specs/0
  FOREIGN KEY (tenant_id, fact_id)         REFERENCES fact (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, spec_version_id) REFERENCES site_spec_version (tenant_id, id) ON DELETE CASCADE,
  UNIQUE (spec_version_id, json_pointer, fact_id)
);
CREATE INDEX fact_usage_by_fact ON fact_usage (tenant_id, fact_id);

CREATE TABLE site_domain (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  site_id      uuid NOT NULL,
  hostname     text NOT NULL UNIQUE CHECK (hostname = lower(hostname) AND hostname ~ '^[a-z0-9.-]+\.[a-z]{2,}$'),
  is_primary   boolean NOT NULL DEFAULT false,
  status       text NOT NULL DEFAULT 'PENDING_DNS'
               CHECK (status IN ('PENDING_DNS','VERIFYING','ACTIVE','FAILED','REMOVED')),
  provider_ref text,                                -- 例如 Cloudflare for SaaS 的 custom hostname id
  verification jsonb,                               -- 需要商户添加的 TXT / CNAME 记录
  ssl_status   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, site_id) REFERENCES site (tenant_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX site_domain_one_primary ON site_domain (site_id) WHERE is_primary;

CREATE TABLE mail_dns_setup (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  domain_id         uuid NOT NULL,
  provider          text NOT NULL CHECK (provider IN ('GOOGLE_WORKSPACE','MICROSOFT_365','ZOHO','OTHER')),
  purpose           text NOT NULL CHECK (purpose IN ('STAFF_MAILBOX','TRANSACTIONAL','MARKETING')),
  sending_subdomain text,                           -- 营销 / 开发信必须用独立子域
  expected_records  jsonb NOT NULL,                 -- MX / SPF / DKIM / DMARC
  last_check        jsonb,
  status            text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','OK','MISMATCH')),
  checked_at        timestamptz,
  FOREIGN KEY (tenant_id, domain_id) REFERENCES site_domain (tenant_id, id) ON DELETE CASCADE,
  CHECK (purpose <> 'MARKETING' OR sending_subdomain IS NOT NULL)
);

CREATE TABLE glossary_term (                       -- 行业术语库：中文原词 → 目标语言标准译法
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  source_zh text NOT NULL,
  locale    text NOT NULL,
  target    text NOT NULL,
  note      text,
  UNIQUE (tenant_id, source_zh, locale)
);

-- =====================================================================
-- 4. C4 询盘收件箱与通知
-- =====================================================================
CREATE TABLE inquiry (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  site_id           uuid,
  channel           text NOT NULL CHECK (channel IN ('WEB_FORM','EMAIL','WHATSAPP','ZALO','TRADE_SHOW','MANUAL')),
  external_ref      text,                           -- 渠道侧消息 ID，用于幂等
  -- 以下为买家个人信息（PII）：送模型前脱敏，按 pii_purge_after 清理
  buyer_name        text,
  buyer_email       text,
  buyer_phone       text,
  buyer_company     text,
  buyer_country     char(2),
  language          text,
  subject           text,
  message           text NOT NULL,
  attachments       jsonb NOT NULL DEFAULT '[]',     -- 附件先隔离扫描，记录扫描结果
  product_ids       uuid[] NOT NULL DEFAULT '{}',
  summary_zh        text,
  risk_level        text CHECK (risk_level IN ('LOW','MEDIUM','HIGH')),
  risk_reasons      jsonb,
  spam_score        numeric(4,3) CHECK (spam_score BETWEEN 0 AND 1),
  status            text NOT NULL DEFAULT 'NEW'
                    CHECK (status IN ('NEW','TRIAGED','REPLIED','FOLLOW_UP','QUOTED','WON','LOST','SPAM')),
  assignee_id       uuid REFERENCES user_account(id),
  received_at       timestamptz NOT NULL DEFAULT now(),
  first_notified_at timestamptz,                    -- 指标：送达时延 = first_notified_at - received_at
  first_replied_at  timestamptz,                    -- 指标：首次回复时长
  consent           jsonb,                          -- 表单同意文本版本、时间
  pii_purge_after   date,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, channel, external_ref),
  FOREIGN KEY (tenant_id, site_id) REFERENCES site (tenant_id, id)
);
CREATE INDEX inquiry_inbox ON inquiry (tenant_id, status, received_at DESC);

CREATE TABLE inquiry_event (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  inquiry_id uuid NOT NULL,
  type       text NOT NULL CHECK (type IN ('NOTE','STATUS_CHANGE','ASSIGN','REPLY_DRAFTED','REPLY_SENT',
                                           'RISK_FLAG','PAYMENT_CHANGE_ALERT')),
  actor_type text NOT NULL CHECK (actor_type IN ('USER','AI','SYSTEM')),
  actor_id   uuid REFERENCES user_account(id),
  payload    jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, inquiry_id) REFERENCES inquiry (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX inquiry_event_timeline ON inquiry_event (tenant_id, inquiry_id, created_at);

CREATE TABLE notification_binding (                -- 用户绑定的通知渠道
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES user_account(id) ON DELETE CASCADE,
  channel     text NOT NULL CHECK (channel IN ('WECHAT','WHATSAPP','ZALO','EMAIL')),
  address     text NOT NULL,                        -- openid / 手机号 / 邮箱
  verified_at timestamptz,
  UNIQUE (tenant_id, user_id, channel)
);

CREATE TABLE notification (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  user_id             uuid NOT NULL REFERENCES user_account(id),
  channel             text NOT NULL CHECK (channel IN ('WECHAT','WHATSAPP','ZALO','EMAIL','IN_APP')),
  template_key        text NOT NULL,
  payload             jsonb NOT NULL,
  status              text NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED','SENT','DELIVERED','FAILED')),
  provider_message_id text,
  error               text,
  dedupe_key          text,                         -- 防止同一事件重复推送
  created_at          timestamptz NOT NULL DEFAULT now(),
  sent_at             timestamptz,
  UNIQUE (tenant_id, dedupe_key)
);

-- =====================================================================
-- 5. C6 交付工作台（顾问用）
-- =====================================================================
CREATE TABLE onboarding_project (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL UNIQUE REFERENCES tenant(id) ON DELETE CASCADE,
  stage                 text NOT NULL DEFAULT 'COLLECTING'
                        CHECK (stage IN ('COLLECTING','EXTRACTING','CONFIRMING','BUILDING','QA','LAUNCHED')),
  consultant_id         uuid REFERENCES user_account(id),
  started_at            timestamptz NOT NULL DEFAULT now(),
  materials_complete_at timestamptz,                -- “资料齐全”时刻，7 天上线承诺从这里起算
  target_launch_at      timestamptz,
  launched_at           timestamptz,
  UNIQUE (tenant_id, id)
);

CREATE TABLE checklist_item (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  project_id uuid NOT NULL,
  key        text NOT NULL,                         -- 清单项代码，定义在代码仓库
  status     text NOT NULL DEFAULT 'TODO' CHECK (status IN ('TODO','DONE','NA','BLOCKED')),
  note       text,
  updated_by uuid REFERENCES user_account(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, key),
  FOREIGN KEY (tenant_id, project_id) REFERENCES onboarding_project (tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE time_entry (                          -- 指标：单商户交付工时
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  project_id    uuid NOT NULL,
  staff_user_id uuid NOT NULL REFERENCES user_account(id),
  minutes       int NOT NULL CHECK (minutes BETWEEN 1 AND 720),
  activity      text NOT NULL CHECK (activity IN ('MATERIAL_COLLECTION','FACT_CONFIRMATION','SITE_REVIEW','QA',
                                                  'DNS_EMAIL','SOCIAL_AUTH','TRAINING','SUPPORT','OTHER')),
  note          text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, project_id) REFERENCES onboarding_project (tenant_id, id) ON DELETE CASCADE
);

-- =====================================================================
-- 6. C8 工作流与模型网关
-- =====================================================================
CREATE TABLE workflow_run (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  workflow_key     text NOT NULL CHECK (workflow_key IN ('W1_INTAKE','W2_SITE_BUILD','W3_SITE_EDIT',
                                                         'W4_INQUIRY','W5_WEEKLY_BRIEF')),
  workflow_version text NOT NULL,
  status           text NOT NULL DEFAULT 'QUEUED'
                   CHECK (status IN ('QUEUED','RUNNING','WAITING_APPROVAL','SUCCEEDED','FAILED','CANCELLED')),
  trigger_info     jsonb NOT NULL,
  input            jsonb,
  output           jsonb,
  error            text,
  cost_micros      bigint NOT NULL DEFAULT 0 CHECK (cost_micros >= 0),
  budget_micros    bigint NOT NULL CHECK (budget_micros > 0),
  idempotency_key  text,
  started_at       timestamptz NOT NULL DEFAULT now(),
  finished_at      timestamptz,
  UNIQUE (tenant_id, idempotency_key),
  UNIQUE (tenant_id, id)
);
CREATE INDEX workflow_run_active ON workflow_run (tenant_id, status) WHERE status IN ('QUEUED','RUNNING','WAITING_APPROVAL');

CREATE TABLE workflow_step (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  run_id      uuid NOT NULL,
  step_key    text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('AI','PROGRAM','HUMAN')),
  status      text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','RUNNING','SUCCEEDED','FAILED','SKIPPED')),
  attempt     int NOT NULL DEFAULT 1 CHECK (attempt BETWEEN 1 AND 10),
  input       jsonb,
  output      jsonb,
  error       text,
  started_at  timestamptz,
  finished_at timestamptz,
  UNIQUE (run_id, step_key, attempt),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES workflow_run (tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE approval_request (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  run_id         uuid,
  subject_type   text NOT NULL CHECK (subject_type IN ('FACT_BATCH','SPEC_VERSION','SITE_RELEASE','REPLY_DRAFT',
                                                       'OUTREACH_EMAIL','SOCIAL_POST')),
  subject_id     uuid NOT NULL,
  requested_from uuid NOT NULL REFERENCES user_account(id),
  channel        text NOT NULL CHECK (channel IN ('WECHAT','WHATSAPP','ZALO','EMAIL','IN_APP')),
  summary_zh     text NOT NULL,
  status         text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED','EXPIRED')),
  decided_at     timestamptz,
  decision_note  text,
  expires_at     timestamptz NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, run_id) REFERENCES workflow_run (tenant_id, id),
  CHECK (status NOT IN ('APPROVED','REJECTED') OR decided_at IS NOT NULL)
);
CREATE INDEX approval_pending ON approval_request (tenant_id, requested_from) WHERE status = 'PENDING';

-- 模型端点与准入表：全局配置，只有平台可写
CREATE TABLE model_endpoint (
  id                           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key                          text NOT NULL UNIQUE,      -- 例如 qwen-ocr-intl-sg、deepseek-selfhost-sg
  provider                     text NOT NULL,             -- alibaba-intl / self-hosted / inference-vendor-x / deepseek …
  model                        text NOT NULL,
  base_url                     text NOT NULL,             -- OpenAI 兼容接口地址
  hosting                      text NOT NULL CHECK (hosting IN ('SELF_HOSTED','VENDOR')),
  data_region                  char(2) NOT NULL,          -- 数据处理与存储所在国家
  allows_personal_data         boolean NOT NULL DEFAULT false,
  enabled                      boolean NOT NULL DEFAULT true,
  input_price_micros_per_mtok  bigint,
  output_price_micros_per_mtok bigint,
  created_at                   timestamptz NOT NULL DEFAULT now(),
  CHECK (lower(provider) NOT IN ('anthropic','openai')),   -- 决策：生产路径不使用 Claude / GPT
  CHECK (NOT allows_personal_data OR data_region <> 'CN')  -- 含个人信息的任务不发往中国境内端点
);

CREATE TABLE model_policy (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_key             text NOT NULL,              -- 例如 intake.extract、inquiry.summarize、site.patch
  data_level           text NOT NULL CHECK (data_level IN ('PUBLIC','INTERNAL','PERSONAL')),
  primary_endpoint_id  uuid NOT NULL REFERENCES model_endpoint(id),
  fallback_endpoint_id uuid REFERENCES model_endpoint(id),
  max_output_tokens    int NOT NULL CHECK (max_output_tokens > 0),
  timeout_ms           int NOT NULL CHECK (timeout_ms BETWEEN 1000 AND 600000),
  enabled              boolean NOT NULL DEFAULT true,
  UNIQUE (task_key, data_level),
  CHECK (fallback_endpoint_id IS NULL OR fallback_endpoint_id <> primary_endpoint_id)
);

CREATE FUNCTION trg_model_policy_pii_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.data_level = 'PERSONAL' AND EXISTS (
       SELECT 1 FROM model_endpoint e
       WHERE e.id IN (NEW.primary_endpoint_id, NEW.fallback_endpoint_id)
         AND NOT e.allows_personal_data) THEN
    RAISE EXCEPTION 'PERSONAL data policy may only use endpoints with allows_personal_data = true';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER model_policy_pii_guard BEFORE INSERT OR UPDATE ON model_policy
  FOR EACH ROW EXECUTE FUNCTION trg_model_policy_pii_guard();

CREATE TABLE model_call (                           -- 每次模型调用的计量；默认不存提示词与回复正文
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  run_id         uuid,
  step_id        uuid,
  endpoint_id    uuid NOT NULL REFERENCES model_endpoint(id),
  task_key       text NOT NULL,
  data_level     text NOT NULL CHECK (data_level IN ('PUBLIC','INTERNAL','PERSONAL')),
  prompt_version text NOT NULL,
  input_tokens   int NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens  int NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  cost_micros    bigint NOT NULL DEFAULT 0 CHECK (cost_micros >= 0),
  latency_ms     int,
  status         text NOT NULL CHECK (status IN ('OK','ERROR','TIMEOUT','FALLBACK_OK')),
  error_code     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, run_id)  REFERENCES workflow_run  (tenant_id, id),
  FOREIGN KEY (tenant_id, step_id) REFERENCES workflow_step (tenant_id, id)
);
CREATE INDEX model_call_cost ON model_call (tenant_id, created_at);

-- =====================================================================
-- 7. C7 平台底座：计量、订阅、审计
-- =====================================================================
CREATE TABLE usage_record (
  tenant_id   uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  meter       text NOT NULL CHECK (meter IN ('AI_COST_MICROS','STORAGE_BYTES','INQUIRIES','WHATSAPP_MESSAGES',
                                             'STAFF_MINUTES','PAGEVIEWS')),
  period_date date NOT NULL,
  quantity    bigint NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  PRIMARY KEY (tenant_id, meter, period_date)
);

CREATE TABLE subscription (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL UNIQUE REFERENCES tenant(id) ON DELETE CASCADE,
  plan            text NOT NULL,
  status          text NOT NULL CHECK (status IN ('TRIAL','ACTIVE','PAST_DUE','CANCELLED')),
  billing_entity  text NOT NULL CHECK (billing_entity IN ('MY','US')),  -- 由哪家公司开票
  currency        char(3) NOT NULL CHECK (currency IN ('MYR','SGD','VND','USD')),
  setup_fee_minor  bigint NOT NULL DEFAULT 0 CHECK (setup_fee_minor >= 0),   -- 最小货币单位（VND 无辅币，即“盾”）
  annual_fee_minor bigint NOT NULL CHECK (annual_fee_minor >= 0),
  period_start    date NOT NULL,
  period_end      date NOT NULL,
  external_ref    text,                             -- 支付或开票系统中的编号（如 MyInvois 文档号）
  CHECK (period_end > period_start)
);

CREATE TABLE audit_log (                           -- 只增不改：应用角色没有 UPDATE / DELETE 权限
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid REFERENCES tenant(id) ON DELETE SET NULL,
  actor_type  text NOT NULL CHECK (actor_type IN ('USER','STAFF','AI','SYSTEM')),
  actor_id    uuid,
  action      text NOT NULL,                        -- 例如 fact.confirm、release.publish、domain.add
  target_type text NOT NULL,
  target_id   uuid,
  ip          inet,
  metadata    jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_tenant_time ON audit_log (tenant_id, created_at DESC);

COMMIT;
