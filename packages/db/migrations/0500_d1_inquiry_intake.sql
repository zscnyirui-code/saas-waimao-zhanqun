-- =====================================================================
-- 0500_d1_inquiry_intake.sql · D1 询盘入口
-- 模块卡“数据”：inquiry、inquiry_item、inquiry_attachment、inquiry_event（共用规范 §4“新增 inquiry_item、inquiry_attachment”）。
--
--   * inquiry.status 改成 packages/core/src/state-machines.ts 的 inquiryMachine（旧值映射：TRIAGED、REPLIED → IN_PROGRESS，
--     FOLLOW_UP → NEGOTIATING）。流转规则只在 core 里定义一处，数据库只限定取值。
--   * 买家端（app_public）只能 INSERT，而且只给必要的列：状态、评分、负责人、清理日期这些内部字段一律拿不到；
--     策略限定 tenant_id = app_tenant_id()，只能是网站表单、必须带幂等键和同意记录。买家端读不到任何询盘。
--   * 幂等：同一渠道同一外部消息编号只入库一次（基线的 UNIQUE (tenant_id, channel, external_ref) 保留）；
--     表单每次提交带幂等键，UNIQUE (tenant_id, idempotency_key)，重复提交只算一条（D1-06）。
--   * 清理依据 pii_purge_after（基线已有）：插入时没给就由触发器补上——正常询盘 12 个月，垃圾与测试询盘 30 天；
--     改成垃圾时改为 30 天后（共用规范 §5.5、D2-11）。商户自定的保留期由处理询盘的工作流按 inquiry_setting 改写。
--   * inquiry_event 是询盘的时间线：商户只能加、不能改不能删；随询盘一起删除（所以不登记为只增不改，见登记簿说明）。
-- 联系人（contact_id）、会话（conversation_id）两列在 0520、0530 里随那两张表一起加。
-- =====================================================================

-- ---------- 1. 换掉四条旧的取值约束：inquiry.status / channel，inquiry_event.type / actor_type ----------
-- 约束名从系统表里查，不靠猜；每列应当恰好有一条只管这一列的 CHECK。
-- inquiry.status 的新取值（IN_PROGRESS、NEGOTIATING）旧约束不允许，所以顺序是：拆旧约束 → 映射旧值 → 立新约束；
-- 三步在迁移器包裹的同一个事务里，中间没有空档。
DO $$
DECLARE
  target record;
  c text;
  n int;
BEGIN
  FOR target IN
    SELECT * FROM (VALUES ('inquiry', 'status'), ('inquiry', 'channel'), ('inquiry_event', 'type'), ('inquiry_event', 'actor_type')) AS v(tbl, col)
  LOOP
    n := 0;
    FOR c IN
      SELECT con.conname FROM pg_constraint con
      WHERE con.conrelid = target.tbl::regclass AND con.contype = 'c'
        AND con.conkey = ARRAY[(SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = con.conrelid AND a.attname = target.col)]
    LOOP
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', target.tbl, c);
      n := n + 1;
    END LOOP;
    IF n <> 1 THEN
      RAISE EXCEPTION '%.% 上应当恰好有一条 CHECK 约束，实际找到 % 条', target.tbl, target.col, n;
    END IF;
  END LOOP;
END $$;

-- 业务表强制了行级安全，所有者不切角色时一行也看不到：映射旧值要切到平台角色
SET LOCAL ROLE app_platform;
UPDATE inquiry SET status = 'IN_PROGRESS' WHERE status IN ('TRIAGED', 'REPLIED');
UPDATE inquiry SET status = 'NEGOTIATING' WHERE status = 'FOLLOW_UP';
-- 下面要给基线列补形状约束：先把明显能救的旧值规整好（国家代码转大写、救不了的置空）
UPDATE inquiry SET buyer_country = upper(buyer_country) WHERE buyer_country ~ '^[a-z]{2}$';
UPDATE inquiry SET buyer_country = NULL WHERE buyer_country !~ '^[A-Z]{2}$';
UPDATE inquiry SET language = NULL WHERE language !~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$';
RESET ROLE;

-- 与 packages/core 的 inquiryMachine.states 逐字一致
ALTER TABLE inquiry ADD CONSTRAINT inquiry_status_check
  CHECK (status IN ('NEW', 'IN_PROGRESS', 'QUOTED', 'NEGOTIATING', 'WON', 'LOST', 'SPAM'));
-- 渠道：基线的取值全保留；加上站点聊天窗（D5-02 留资生成询盘）与 Telegram（D2-12、D5-08，R2）
ALTER TABLE inquiry ADD CONSTRAINT inquiry_channel_check
  CHECK (channel IN ('WEB_FORM', 'WEB_CHAT', 'EMAIL', 'WHATSAPP', 'TELEGRAM', 'ZALO', 'TRADE_SHOW', 'MANUAL'));

-- 时间线的事件类型：基线的七种全保留，加上回执（D1-08）、合并（D2-07）、标签（D2-06）、买家回信（D3-11）
ALTER TABLE inquiry_event ADD CONSTRAINT inquiry_event_type_check
  CHECK (type IN ('NOTE', 'STATUS_CHANGE', 'ASSIGN', 'REPLY_DRAFTED', 'REPLY_SENT', 'RISK_FLAG', 'PAYMENT_CHANGE_ALERT',
                  'RECEIPT_SENT', 'MERGED', 'TAGS_CHANGED', 'BUYER_REPLIED'));
-- 推动者与 packages/core 的 ACTOR_TYPES 一致（基线三种是它的子集，不用映射）
ALTER TABLE inquiry_event ADD CONSTRAINT inquiry_event_actor_type_check
  CHECK (actor_type IN ('USER', 'STAFF', 'AI', 'SYSTEM', 'BUYER', 'PROVIDER'));
ALTER TABLE inquiry_event ADD CONSTRAINT inquiry_event_person_has_id
  CHECK (actor_type NOT IN ('USER', 'STAFF') OR actor_id IS NOT NULL);
ALTER TABLE inquiry_event ADD CONSTRAINT inquiry_event_payload_shape
  CHECK (jsonb_typeof(payload) = 'object');

-- ---------- 2. inquiry：入口、反垃圾、归因、补全、评分 ----------
ALTER TABLE inquiry
  ADD COLUMN idempotency_key    text,                                -- D1-06 每次提交带的幂等键（浏览器生成，重试时不变）
  ADD COLUMN is_test            boolean NOT NULL DEFAULT false,      -- D1-07 平台每日自测提交的测试询盘：不进商户列表
  ADD COLUMN intake_signals     jsonb NOT NULL DEFAULT '{}',         -- D1-04 边缘侧观察到的事实：人机验证结果、诱饵字段、填表用时、限速桶
  ADD COLUMN spam_reasons       jsonb,                               -- D1-04 判为垃圾的理由（工作流写），供商户在隔离箱里复核
  ADD COLUMN quality_tier       text,                                -- D1-10 质量评分三档
  ADD COLUMN quality_reasons    jsonb,                               -- D1-10 评分理由：有具体数量与规格、企业邮箱、国家与产品匹配等
  ADD COLUMN buyer_website      text,                                -- D1-09 由邮箱域名推出的公司网站
  ADD COLUMN buyer_time_zone    text,                                -- D1-09 识别出的时区（IANA）
  ADD COLUMN referrer_url       text,                                -- D1-05 来源网站
  ADD COLUMN landing_url        text,                                -- D1-05 落地页
  ADD COLUMN utm                jsonb NOT NULL DEFAULT '{}',         -- D1-05 推广参数：source / medium / campaign / term / content
  ADD COLUMN viewed_product_ids uuid[] NOT NULL DEFAULT '{}',        -- D1-05 本次访问看过的产品
  ADD COLUMN first_touch        jsonb,                               -- G2-03 同一买家 30 天内首次来源的另一份记录
  ADD COLUMN source_post_id     uuid,                                -- D1-05 来自平台发的帖子时，关联到那条帖子（F 域的 social_post，外键集成时加）
  ADD COLUMN updated_at         timestamptz NOT NULL DEFAULT now();

ALTER TABLE inquiry
  ADD CONSTRAINT inquiry_idempotency_key_uq UNIQUE (tenant_id, idempotency_key),
  ADD CONSTRAINT inquiry_idempotency_key_shape CHECK (idempotency_key ~ '^[A-Za-z0-9_.:-]{16,128}$'),
  ADD CONSTRAINT inquiry_quality_tier_check CHECK (quality_tier IN ('HIGH_INTENT', 'NORMAL', 'SUSPICIOUS')),
  ADD CONSTRAINT inquiry_quality_has_reasons CHECK (quality_tier IS NULL OR (quality_reasons IS NOT NULL AND jsonb_typeof(quality_reasons) = 'array')),
  ADD CONSTRAINT inquiry_spam_reasons_shape CHECK (spam_reasons IS NULL OR jsonb_typeof(spam_reasons) = 'array'),
  ADD CONSTRAINT inquiry_intake_signals_shape CHECK (jsonb_typeof(intake_signals) = 'object' AND length(intake_signals::text) <= 4000),
  ADD CONSTRAINT inquiry_utm_shape CHECK (jsonb_typeof(utm) = 'object'
                                          AND (utm - ARRAY['source', 'medium', 'campaign', 'term', 'content']) = '{}'::jsonb
                                          AND length(utm::text) <= 1500),
  ADD CONSTRAINT inquiry_first_touch_shape CHECK (first_touch IS NULL OR (jsonb_typeof(first_touch) = 'object' AND length(first_touch::text) <= 4000)),
  ADD CONSTRAINT inquiry_viewed_products_limit CHECK (cardinality(viewed_product_ids) <= 50),
  ADD CONSTRAINT inquiry_urls_length CHECK (length(referrer_url) <= 2048 AND length(landing_url) <= 2048),
  ADD CONSTRAINT inquiry_buyer_website_shape CHECK (buyer_website ~ '^https?://[^[:space:]]+$' AND length(buyer_website) <= 2048),
  ADD CONSTRAINT inquiry_buyer_time_zone_shape CHECK (buyer_time_zone ~ '^[A-Za-z0-9_+-]+(/[A-Za-z0-9_+-]+){0,2}$'),
  -- 买家端能写的基线列：给出形状与长度上限，公开入口不能往库里灌任意大的东西
  ADD CONSTRAINT inquiry_message_shape CHECK (btrim(message) <> '' AND length(message) <= 20000),
  ADD CONSTRAINT inquiry_subject_length CHECK (length(subject) <= 500),
  ADD CONSTRAINT inquiry_buyer_name_length CHECK (length(buyer_name) <= 200),
  ADD CONSTRAINT inquiry_buyer_company_length CHECK (length(buyer_company) <= 300),
  ADD CONSTRAINT inquiry_buyer_phone_length CHECK (length(buyer_phone) <= 50),
  ADD CONSTRAINT inquiry_buyer_email_shape CHECK (length(buyer_email) <= 320 AND buyer_email ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  ADD CONSTRAINT inquiry_buyer_country_shape CHECK (buyer_country ~ '^[A-Z]{2}$'),
  ADD CONSTRAINT inquiry_language_shape CHECK (language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
  ADD CONSTRAINT inquiry_consent_shape CHECK (consent IS NULL OR jsonb_typeof(consent) = 'object');

-- 清理任务按日期扫（平台角色，跨租户）
CREATE INDEX inquiry_purge_due ON inquiry (pii_purge_after);

-- 写定后不可改的列；清理日期的默认值与“改成垃圾”时的改写
CREATE FUNCTION trg_inquiry_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  today date := (now() AT TIME ZONE 'UTC')::date;
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- R-056：商户/买家插入时给的清理日期一律忽略；平台程序可以按租户设置写
    IF current_user <> 'app_platform' OR NEW.pii_purge_after IS NULL THEN
      NEW.pii_purge_after := CASE
        WHEN NEW.status = 'SPAM' OR NEW.is_test THEN today + 30
        ELSE ((NEW.received_at AT TIME ZONE 'UTC') + interval '12 months')::date
      END;
    END IF;
    RETURN NEW;
  END IF;

  IF ROW(NEW.tenant_id, NEW.channel, NEW.received_at, NEW.is_test, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.tenant_id, OLD.channel, OLD.received_at, OLD.is_test, OLD.created_at) THEN
    RAISE EXCEPTION '询盘的租户、渠道、收到时间、测试标记写定后不可改';
  END IF;
  -- 外部编号与幂等键是防重放的依据：写定之后不能再改（补写一次可以）
  IF (OLD.external_ref IS NOT NULL AND NEW.external_ref IS DISTINCT FROM OLD.external_ref)
     OR (OLD.idempotency_key IS NOT NULL AND NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key) THEN
    RAISE EXCEPTION '询盘的外部消息编号、幂等键写定后不可改';
  END IF;

  -- 状态进出“垃圾”时，这条语句没有自己指定清理日期的，由这里改写
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.pii_purge_after IS NOT DISTINCT FROM OLD.pii_purge_after THEN
    IF NEW.status = 'SPAM' THEN
      -- R-120：挂着报价的询盘标成垃圾时不缩短清理日期（报价要按正常保留期）
      IF to_regclass('public.quote') IS NULL OR NOT EXISTS (
           SELECT 1 FROM quote q WHERE q.tenant_id = NEW.tenant_id AND q.inquiry_id = NEW.id) THEN
        NEW.pii_purge_after := today + 30;
      END IF;
    ELSIF OLD.status = 'SPAM' THEN
      NEW.pii_purge_after := greatest(((NEW.received_at AT TIME ZONE 'UTC') + interval '12 months')::date, today + 30);
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER inquiry_guard BEFORE INSERT OR UPDATE ON inquiry
  FOR EACH ROW EXECUTE FUNCTION trg_inquiry_guard();
CREATE TRIGGER inquiry_touch_updated_at BEFORE UPDATE ON inquiry
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

COMMENT ON TABLE inquiry IS 'D1 询盘：买家留下的每一条信息（网站表单、聊天留资、邮件、WhatsApp、手工录入）。买家端只能按列写入网站表单询盘、读不到；状态取值与 packages/core 的 inquiryMachine 一致。清理依据：pii_purge_after（正常 12 个月、垃圾与测试 30 天，§5.5）';
COMMENT ON COLUMN inquiry.status IS 'inquiryMachine：NEW 新 → IN_PROGRESS 处理中 → QUOTED 已报价 → NEGOTIATING 洽谈中 → WON 成交 / LOST 流失；任意 → SPAM 垃圾。流转规则在 packages/core，库里只限定取值';
COMMENT ON COLUMN inquiry.buyer_name IS 'PII：买家姓名';
COMMENT ON COLUMN inquiry.buyer_email IS 'PII：买家邮箱（按买家填写的原样保存；送模型前替换成占位符，D2-08）';
COMMENT ON COLUMN inquiry.buyer_phone IS 'PII：买家电话（原样保存；送模型前替换成占位符，D2-08）';
COMMENT ON COLUMN inquiry.buyer_company IS 'PII：买家公司名（个体经营的买家，公司名就是人名）';
COMMENT ON COLUMN inquiry.subject IS 'PII：买家写的标题，可能含个人信息';
COMMENT ON COLUMN inquiry.message IS 'PII：买家写的正文，可能含个人信息；送模型前脱敏';
COMMENT ON COLUMN inquiry.buyer_country IS 'D1-09 由来源地址得到的国家，只存国家代码，不存 IP 与完整地址';
COMMENT ON COLUMN inquiry.consent IS '表单同意文本的版本与时间（D1、C10）；网站表单询盘必须带';
COMMENT ON COLUMN inquiry.pii_purge_after IS '清理依据：到期由平台的保留期任务删除整条询盘（连同条目、附件、时间线）。正常询盘默认 12 个月（商户可调，D2-11），垃圾与测试询盘 30 天';
COMMENT ON COLUMN inquiry.idempotency_key IS 'D1-06 表单提交的幂等键：同一租户内唯一，重复提交只算一条。买家端写 INSERT … ON CONFLICT DO NOTHING，不写冲突列（写了列名就要对那几列有 SELECT 权限，买家端没有）';
COMMENT ON COLUMN inquiry.is_test IS 'D1-07 平台每日自测的测试询盘：不出现在商户列表里（应用层过滤），30 天清理';
COMMENT ON COLUMN inquiry.intake_signals IS 'D1-04 边缘侧观察到的反垃圾信号（人机验证结果、诱饵字段、填表用时、限速），只是事实，不是结论；结论在 status、spam_score、spam_reasons。不放 IP 地址（D1-09 只存国家）';
COMMENT ON COLUMN inquiry.spam_reasons IS 'D1-04 判为垃圾的理由（数组），由工作流写；买家端写不了';
COMMENT ON COLUMN inquiry.quality_tier IS 'D1-10 HIGH_INTENT 高意向 / NORMAL 一般 / SUSPICIOUS 可疑；必须带理由 quality_reasons';
COMMENT ON COLUMN inquiry.risk_level IS '诈骗风险（例如对方要求改收款账户），与垃圾判定、质量评分是三回事';
COMMENT ON COLUMN inquiry.attachments IS '废弃：附件改由 inquiry_attachment 逐个记录（含扫描结果）。按 J4 先加新结构，旧列本轮不删，新代码不再写';
COMMENT ON COLUMN inquiry.product_ids IS '涉及的产品（含 AI 从正文里认出的），供按产品筛选；买家明确选的产品与数量在 inquiry_item';
COMMENT ON COLUMN inquiry.source_post_id IS 'D1-05 来自平台发的帖子：指向 F 域 social_post (tenant_id, id)，外键由集成迁移加';
COMMENT ON COLUMN inquiry.first_touch IS 'G2-03 同一买家 30 天内首次来源的快照（referrer、landing、utm、时间）';
COMMENT ON COLUMN inquiry.utm IS 'D1-05 推广参数，只允许 source / medium / campaign / term / content 五个键';

-- ---------- 3. inquiry 的保护：商户读写本租户；买家端只按列写入网站表单询盘 ----------
SELECT app_secure_tenant_table('inquiry');
GRANT INSERT (id, tenant_id, site_id, channel, idempotency_key, buyer_name, buyer_email, buyer_phone, buyer_company,
              buyer_country, buyer_time_zone, language, subject, message, consent, intake_signals,
              referrer_url, landing_url, utm, viewed_product_ids, first_touch, source_post_id, is_test)
  ON inquiry TO app_public;
-- 列级授权已经挡住了内部字段；这里再把“只能是网站表单、状态是新、带幂等键和同意记录”写成策略
CREATE POLICY public_submit ON inquiry FOR INSERT TO app_public
  WITH CHECK (tenant_id = app_tenant_id() AND channel = 'WEB_FORM' AND status = 'NEW'
              AND idempotency_key IS NOT NULL AND consent IS NOT NULL AND assignee_id IS NULL);

UPDATE table_registry SET module = 'D1', public_read = true,
  note = '基线表，由 0500 改到位：状态取 inquiryMachine；买家端只有按列的 INSERT（网站表单，带幂等键与同意记录），读不到'
WHERE table_name = 'inquiry';

-- ---------- 4. inquiry_event：时间线只增不改（商户） ----------
SELECT app_secure_tenant_table('inquiry_event', 'SELECT, INSERT');
-- 任何角色都不能改已有的时间线；删除只随询盘（外键级联）或由平台的保留期任务做
CREATE TRIGGER inquiry_event_no_update BEFORE UPDATE ON inquiry_event
  FOR EACH ROW EXECUTE FUNCTION forbid_update_delete();
COMMENT ON TABLE inquiry_event IS 'D2 询盘时间线：备注、状态变化、分配、起草与发出回复、回执、合并、标签、买家回信、风险提示。商户只能加不能改不能删；随询盘删除';
COMMENT ON COLUMN inquiry_event.payload IS '事件细节（对象）；备注正文与提到的同事（D2-06）也在这里，可能含个人信息（PII）';
UPDATE table_registry SET module = 'D2',
  note = '基线表，由 0500 改到位：商户只有 SELECT、INSERT，任何角色不能 UPDATE；随询盘级联删除，所以不登记为只增不改'
WHERE table_name = 'inquiry_event';

-- ---------- 5. inquiry_item：询盘里的产品与数量 ----------
CREATE TABLE inquiry_item (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  inquiry_id   uuid NOT NULL,
  product_id   uuid,                                                   -- 产品被删除后置空，名称快照还在
  product_name text NOT NULL CHECK (length(btrim(product_name)) BETWEEN 1 AND 300),  -- 买家当时看到的产品名
  quantity     numeric(14,3) CHECK (quantity > 0),                     -- D1-02 买家填的数量
  unit         text CHECK (length(btrim(unit)) BETWEEN 1 AND 30),      -- pcs、sets、cartons、kg……
  attributes   jsonb NOT NULL DEFAULT '{}',                            -- D1-01 询价表单带出的行业字段（行业包属性键 → 买家填的值）
  note         text CHECK (length(note) <= 2000),                      -- 买家对这一项的规格、定制说明
  position     smallint NOT NULL DEFAULT 0 CHECK (position BETWEEN 0 AND 99),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, inquiry_id) REFERENCES inquiry (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id) ON DELETE SET NULL (product_id),
  CONSTRAINT inquiry_item_unit_needs_quantity CHECK (unit IS NULL OR quantity IS NOT NULL),
  CONSTRAINT inquiry_item_attributes_shape CHECK (jsonb_typeof(attributes) = 'object' AND length(attributes::text) <= 4000)
);
CREATE INDEX inquiry_item_by_inquiry ON inquiry_item (tenant_id, inquiry_id, position);
CREATE INDEX inquiry_item_by_product ON inquiry_item (tenant_id, product_id) WHERE product_id IS NOT NULL;

COMMENT ON TABLE inquiry_item IS 'D1 询盘条目：询价表单带出的当前产品与行业字段（D1-01）、询盘车里的多个产品和数量（D1-02）。买家端只能按列写入；随询盘删除';
COMMENT ON COLUMN inquiry_item.note IS 'PII：买家写的说明，可能含个人信息';

SELECT app_secure_tenant_table('inquiry_item');
GRANT INSERT (tenant_id, inquiry_id, product_id, product_name, quantity, unit, attributes, note, position)
  ON inquiry_item TO app_public;
CREATE POLICY public_submit ON inquiry_item FOR INSERT TO app_public
  WITH CHECK (tenant_id = app_tenant_id());

-- ---------- 6. inquiry_attachment：买家附件，先隔离扫描 ----------
CREATE TABLE inquiry_attachment (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  inquiry_id  uuid NOT NULL,
  file_name   text NOT NULL CHECK (length(btrim(file_name)) BETWEEN 1 AND 255),
  mime_type   text NOT NULL CHECK (mime_type ~ '^[a-z]+/[a-z0-9][a-z0-9.+-]{0,126}$'),  -- 允许哪些类型由应用配置，这里只管形状
  size_bytes  bigint NOT NULL CHECK (size_bytes BETWEEN 1 AND 20971520),               -- D1-03 限 20 MB
  sha256      char(64) NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  storage_key text NOT NULL CHECK (length(storage_key) BETWEEN 1 AND 1024),            -- 私有桶里的位置（D1-03）
  scan_status text NOT NULL DEFAULT 'PENDING' CHECK (scan_status IN ('PENDING', 'CLEAN', 'INFECTED', 'ERROR')),
  scan_detail text CHECK (length(scan_detail) <= 500),                                  -- 病毒名或扫描出错的原因
  scanned_at  timestamptz,
  uploaded_by uuid REFERENCES user_account(id),                                         -- 商户成员手工补传的附件；买家上传的为空
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, storage_key),
  FOREIGN KEY (tenant_id, inquiry_id) REFERENCES inquiry (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT inquiry_attachment_scanned_shape CHECK ((scan_status = 'PENDING') = (scanned_at IS NULL)),
  CONSTRAINT inquiry_attachment_bad_has_detail CHECK (scan_status NOT IN ('INFECTED', 'ERROR') OR scan_detail IS NOT NULL)
);
CREATE INDEX inquiry_attachment_by_inquiry ON inquiry_attachment (tenant_id, inquiry_id);
CREATE INDEX inquiry_attachment_scan_queue ON inquiry_attachment (created_at) WHERE scan_status = 'PENDING';

-- 文件本身写定后不可改；扫描结果只能由扫描推进：发现病毒是终态，不能被“洗白”
CREATE FUNCTION trg_inquiry_attachment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.tenant_id, NEW.inquiry_id, NEW.file_name, NEW.mime_type, NEW.size_bytes, NEW.sha256, NEW.storage_key, NEW.uploaded_by, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.tenant_id, OLD.inquiry_id, OLD.file_name, OLD.mime_type, OLD.size_bytes, OLD.sha256, OLD.storage_key, OLD.uploaded_by, OLD.created_at) THEN
    RAISE EXCEPTION '附件的文件信息写定后不可改';
  END IF;
  IF OLD.scan_status = 'INFECTED' AND NEW.scan_status <> 'INFECTED' THEN
    RAISE EXCEPTION '已判为带毒的附件不能改成别的结果';
  END IF;
  IF NEW.scan_status IS DISTINCT FROM OLD.scan_status THEN
    NEW.scanned_at := CASE WHEN NEW.scan_status = 'PENDING' THEN NULL ELSE now() END;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER inquiry_attachment_guard BEFORE UPDATE ON inquiry_attachment
  FOR EACH ROW EXECUTE FUNCTION trg_inquiry_attachment_guard();

COMMENT ON TABLE inquiry_attachment IS 'D1 询盘附件（D1-03）：图纸、参考图，存私有桶，扫描通过（CLEAN）之前不给下载。买家端只能按列写入、扫描结果由平台写；随询盘删除（§5.5“询盘附件随询盘”）';
COMMENT ON COLUMN inquiry_attachment.file_name IS 'PII：买家给的文件名，可能含人名';
COMMENT ON COLUMN inquiry_attachment.storage_key IS 'PII：文件内容可能含个人信息；删除行时由保留期任务一并删除对象';
COMMENT ON COLUMN inquiry_attachment.scan_status IS 'PENDING 待扫描 → CLEAN 干净 / INFECTED 带毒（终态）/ ERROR 扫描出错（可重扫）';

-- 商户：读、删本租户的附件，手工补传时只能写文件信息（扫描结果取默认的 PENDING）；扫描由平台角色写
SELECT app_secure_tenant_table('inquiry_attachment', 'SELECT, DELETE');
GRANT INSERT (id, tenant_id, inquiry_id, file_name, mime_type, size_bytes, sha256, storage_key, uploaded_by)
  ON inquiry_attachment TO app_user;
GRANT INSERT (id, tenant_id, inquiry_id, file_name, mime_type, size_bytes, sha256, storage_key)
  ON inquiry_attachment TO app_public;
CREATE POLICY public_submit ON inquiry_attachment FOR INSERT TO app_public
  WITH CHECK (tenant_id = app_tenant_id() AND scan_status = 'PENDING' AND uploaded_by IS NULL);

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('inquiry_item', 'TENANT', 'D1', false, true, '询盘条目：买家端按列 INSERT（策略限定租户），读不到'),
  ('inquiry_attachment', 'TENANT', 'D1', false, true, '询盘附件：买家端按列 INSERT（扫描结果只能是待扫描），读不到；扫描结果由平台写');
