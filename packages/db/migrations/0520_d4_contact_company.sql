-- =====================================================================
-- 0520_d4_contact_company.sql · D4 客户与线索（一）：联系人与公司
-- 模块卡“数据”：contact、company（deal、task、activity 在 0550）。共用规范 §4“新增 contact、company”。
--   * D4-01 R1 起每条询盘自动建联系人：inquiry.contact_id 指向这里；同一租户里同一邮箱只有一个联系人（按邮箱去重）。
--     R2 加公司档案与去重合并：公司按邮箱域名去重；合并就是把引用改到留下的那一条，再删掉重复的那一条。
--   * D4-05 分组与标签：国家、标签（品类、等级用标签表达）。
--   * D4-06 CSV 导入要求填写数据来源：source = IMPORT 时 data_source 必填。
--   * D4-08 按买家删除全部数据：删联系人时询盘上的 contact_id 置空、询盘本身由删除流程按 contact_id 逐条删；
--     时间线（activity）、任务随联系人删除（见 0550）。
--   * 个人数据只放在 contact（姓名、邮箱、电话标 PII，清理依据 pii_purge_after，默认 12 个月）；company 只放企业信息。
-- =====================================================================

-- ---------- 1. company ----------
CREATE TABLE company (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  name         text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 300),
  email_domain text CHECK (email_domain = lower(email_domain) AND length(email_domain) <= 253
                           AND email_domain ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'),  -- 去重依据；免费邮箱的域名不填
  website      text CHECK (website ~ '^https?://[^[:space:]]+$' AND length(website) <= 2048),  -- D1-09 由邮箱域名推出的网站
  country      char(2) CHECK (country ~ '^[A-Z]{2}$'),
  tags         text[] NOT NULL DEFAULT '{}',
  source       text NOT NULL DEFAULT 'MANUAL' CHECK (source IN ('INQUIRY', 'CHAT', 'IMPORT', 'MANUAL')),
  data_source  text CHECK (length(btrim(data_source)) BETWEEN 1 AND 300),            -- D4-06 导入时填写的数据来源
  created_by   uuid REFERENCES user_account(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CONSTRAINT company_email_domain_uq UNIQUE (tenant_id, email_domain),
  CONSTRAINT company_tags_shape CHECK (cardinality(tags) <= 30 AND NOT ('' = ANY (tags)) AND length(array_to_string(tags, ',')) <= 1200),
  CONSTRAINT company_import_has_source CHECK (source <> 'IMPORT' OR data_source IS NOT NULL)
);
CREATE TRIGGER company_touch_updated_at BEFORE UPDATE ON company
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

COMMENT ON TABLE company IS 'D4 买家公司档案（D4-01 R2）：按邮箱域名去重；国家与标签用于分组（D4-05）；导入的要写数据来源（D4-06）。只放企业信息，个人信息在 contact';

SELECT app_secure_tenant_table('company');

-- ---------- 2. contact ----------
CREATE TABLE contact (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  company_id      uuid,
  name            text CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  email           text CHECK (email = lower(email) AND length(email) <= 320 AND email ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  phone           text CHECK (phone ~ '^\+[0-9]{6,15}$'),                               -- 规整成 E.164；规整不了的原样留在询盘里
  country         char(2) CHECK (country ~ '^[A-Z]{2}$'),
  language        text CHECK (language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
  time_zone       text CHECK (time_zone ~ '^[A-Za-z0-9_+-]+(/[A-Za-z0-9_+-]+){0,2}$'),   -- D1-09 识别出的时区
  tags            text[] NOT NULL DEFAULT '{}',
  source          text NOT NULL DEFAULT 'MANUAL' CHECK (source IN ('INQUIRY', 'CHAT', 'IMPORT', 'MANUAL')),
  data_source     text CHECK (length(btrim(data_source)) BETWEEN 1 AND 300),
  created_by      uuid REFERENCES user_account(id),
  pii_purge_after date NOT NULL DEFAULT ((now() AT TIME ZONE 'UTC') + interval '12 months')::date,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  -- D4-01 每条询盘自动建联系人时按邮箱去重
  CONSTRAINT contact_email_uq UNIQUE (tenant_id, email),
  FOREIGN KEY (tenant_id, company_id) REFERENCES company (tenant_id, id) ON DELETE SET NULL (company_id),
  CONSTRAINT contact_has_identity CHECK (num_nonnulls(name, email, phone) > 0),
  CONSTRAINT contact_tags_shape CHECK (cardinality(tags) <= 30 AND NOT ('' = ANY (tags)) AND length(array_to_string(tags, ',')) <= 1200),
  CONSTRAINT contact_import_has_source CHECK (source <> 'IMPORT' OR data_source IS NOT NULL)
);
CREATE INDEX contact_by_company ON contact (tenant_id, company_id) WHERE company_id IS NOT NULL;
CREATE INDEX contact_purge_due ON contact (pii_purge_after);
CREATE TRIGGER contact_touch_updated_at BEFORE UPDATE ON contact
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

COMMENT ON TABLE contact IS 'D4 联系人（D4-01）：每条询盘、每次聊天留资自动建，按邮箱去重；可归到公司；可按买家导出或删除全部数据（D4-08）。清理依据：pii_purge_after（默认 12 个月，有新往来时由应用顺延；商户可调，§5.5）';
COMMENT ON COLUMN contact.name IS 'PII：买家姓名';
COMMENT ON COLUMN contact.email IS 'PII：买家邮箱（小写，租户内唯一）';
COMMENT ON COLUMN contact.phone IS 'PII：买家电话或 WhatsApp 号码（E.164）';
COMMENT ON COLUMN contact.pii_purge_after IS '清理依据：到期且没有新的往来时，由平台的保留期任务删除联系人及其询盘、会话、时间线';
COMMENT ON COLUMN contact.data_source IS 'D4-06 导入的联系人必须写明数据来源（展会名单、旧 CRM 导出等）';

SELECT app_secure_tenant_table('contact');

-- ---------- 3. inquiry → contact ----------
ALTER TABLE inquiry ADD COLUMN contact_id uuid;
ALTER TABLE inquiry ADD CONSTRAINT inquiry_contact_fk
  FOREIGN KEY (tenant_id, contact_id) REFERENCES contact (tenant_id, id) ON DELETE SET NULL (contact_id);
CREATE INDEX inquiry_by_contact ON inquiry (tenant_id, contact_id) WHERE contact_id IS NOT NULL;
COMMENT ON COLUMN inquiry.contact_id IS 'D4-01 由询盘自动建的联系人（工作流写，买家端写不了）。删联系人时置空；按买家删除数据时由删除流程按这一列把询盘一并删掉';

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('company', 'TENANT', 'D4', false, false, '买家公司档案，按邮箱域名去重；不放个人数据'),
  ('contact', 'TENANT', 'D4', false, false, '联系人，按邮箱去重；个人数据，清理依据 pii_purge_after');
