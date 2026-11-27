-- =====================================================================
-- 0800_g1_analytics.sql · G1 站点统计：事件明细（按月分区）与日汇总
-- 模块卡“数据”：analytics_event、analytics_daily（与共用规范第 4 节“新增 analytics_event（按月分区）、analytics_daily”同名）。
--
--   * analytics_event  事件明细，按 occurred_at 的 UTC 月份做声明式范围分区（G1-06）。
--                      事件取值见 G1-01；I7-04 的注册漏斗“接入 G1”：平台官网本身是一个租户（I7-03），
--                      注册、完成向导、首次充值三种服务端事件记在官网那个租户名下，来源沿用访问时的来源。
--                      隐私（G1-02、G1-03、共用规范 5.3）：不存 IP 明文、不存任何 Cookie 标识、不存能识别个人的标识；
--                      访客去重只存“每日更换的盐 + 来源地址 + 浏览器标识”的哈希；地理只到国家；
--                      页面只存路径（约束里不许带查询串），来源只存域名（不存完整的来源网址）。
--                      过滤（G1-04：爬虫、平台自测、商户自己的访问）在入库之前由边缘做，被过滤的不入库。
--                      买家端（app_public）只能按列 INSERT 站点事件，限定当前租户；入库时刻由数据库盖，买家端填不了，
--                      所以也写不进别的月份的分区。只增不改；明细保留 13 个月，之后整月删分区（共用规范 5.5）。
--                      分区表不能有不含分区键的唯一键：主键是 (tenant_id, occurred_at, id)，不设 UNIQUE (tenant_id, id)
--                      （没有别的表引用事件明细）；幂等键 event_key 的唯一性也带上 occurred_at——
--                      服务端事件与从 Umami 导入的事件都用确定的发生时刻，重放时撞同一行。
--   * analytics_daily  日汇总（UTC 日期，与分区同一口径）：一行 = 一个租户一天的一个指标在一个维度取值上的数。
--                      看板（G1-05）、漏斗与拆分维度（G2-01、G2-02）、社媒平台对比（G3-04）、周报（G4-01）都读它。
--                      商户只读，由平台的汇总任务按唯一键 upsert（重跑不重复）。明细删掉之后只留汇总。
-- 分区的维护：analytics_event_ensure_partitions() 建当前月与之后若干个月的分区（本迁移预建当前月和后两个月），
--   由平台的定时任务每天调用；analytics_event_drop_expired_partitions() 删掉超过保留期的整月分区。
--   这两个函数以库所有者的身份执行（SECURITY DEFINER），只授权给 app_platform：应用角色自己不能建表、删表。
-- 取值来源（逐字一致）：analytics_event.locale ← packages/core/src/locale.ts 的 SITE_LOCALES。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. analytics_event：事件明细（分区父表）
-- ---------------------------------------------------------------------
CREATE TABLE analytics_event (
  id             uuid        NOT NULL DEFAULT gen_random_uuid(),
  tenant_id      uuid        NOT NULL REFERENCES tenant(id),          -- 只增不改的表：不随租户级联删除，清理走保留期任务
  occurred_at    timestamptz NOT NULL DEFAULT now(),                  -- 分区键；买家端不能自己填，一律是入库时刻
  event_type     text        NOT NULL CHECK (event_type IN (
                   -- G1-01 站点事件（买家端写入）
                   'PAGE_VIEW', 'PRODUCT_VIEW', 'FILE_DOWNLOAD', 'FORM_START', 'FORM_SUBMIT',
                   'WHATSAPP_CLICK', 'EMAIL_CLICK', 'PHONE_CLICK', 'LOCALE_SWITCH',
                   -- I7-04 注册漏斗（服务端写入，记在平台官网那个租户名下）
                   'SIGNUP', 'ONBOARDING_COMPLETED', 'FIRST_TOPUP')),
  event_key      text        CHECK (event_key ~ '^[A-Za-z0-9_.:-]{8,160}$'),  -- 幂等键：服务端事件必填，例如 signup:<新租户编号>
  visitor_hash   text        CHECK (visitor_hash ~ '^[0-9a-f]{64}$'),         -- G1-02 每日盐哈希（SHA-256 的十六进制）
  channel        text        NOT NULL DEFAULT 'DIRECT'
                             CHECK (channel IN ('DIRECT', 'ORGANIC_SEARCH', 'PAID', 'SOCIAL', 'EMAIL', 'REFERRAL', 'OTHER')),
  referrer_host  text        CHECK (referrer_host ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'
                                    AND length(referrer_host) <= 253),  -- 只存来源域名，不存完整网址
  utm            jsonb       NOT NULL DEFAULT '{}',                    -- 推广参数：source / medium / campaign / term / content
  page_path      text        CHECK (page_path ~ '^/[^?#[:space:]]*$' AND length(page_path) <= 1024),  -- 只存路径，不带查询串
  locale         text        CHECK (locale IN ('en', 'zh-CN', 'zh-TW', 'es', 'de', 'fr', 'pt', 'ar', 'ru', 'ja', 'vi', 'id', 'ms', 'th', 'ko')),
  country        char(2)     CHECK (country ~ '^[A-Z]{2}$'),            -- G1-03 只到国家
  product_id     uuid,                                                 -- 看的哪个产品（product，软引用：明细保留期与产品无关，产品删了明细照留）
  asset_id       uuid,                                                 -- 下载的哪个文件（asset，软引用，理由同上）
  social_post_id uuid,                                                 -- G3-02 由追踪参数关联到的帖子（F 域 social_post，外键留给集成时决定）
  PRIMARY KEY (tenant_id, occurred_at, id),
  CONSTRAINT analytics_event_utm_shape CHECK (
    CASE WHEN jsonb_typeof(utm) = 'object'
         THEN (utm - ARRAY['source', 'medium', 'campaign', 'term', 'content']) = '{}'::jsonb
              AND NOT jsonb_path_exists(utm, '$.* ? (@.type() != "string")')
              AND length(utm::text) <= 1500
         ELSE false END),
  -- 站点事件来自买家浏览器：必须有访客哈希与页面路径；注册漏斗的三种是服务端事件：必须有幂等键，没有访客哈希
  CONSTRAINT analytics_event_site_shape CHECK (
    event_type IN ('SIGNUP', 'ONBOARDING_COMPLETED', 'FIRST_TOPUP')
    OR (visitor_hash IS NOT NULL AND page_path IS NOT NULL)),
  CONSTRAINT analytics_event_server_shape CHECK (
    event_type NOT IN ('SIGNUP', 'ONBOARDING_COMPLETED', 'FIRST_TOPUP')
    OR (event_key IS NOT NULL AND visitor_hash IS NULL AND product_id IS NULL AND asset_id IS NULL)),
  CONSTRAINT analytics_event_product_view CHECK (event_type <> 'PRODUCT_VIEW' OR product_id IS NOT NULL),
  CONSTRAINT analytics_event_download_asset CHECK ((event_type = 'FILE_DOWNLOAD') = (asset_id IS NOT NULL)),
  CONSTRAINT analytics_event_locale_switch CHECK (event_type <> 'LOCALE_SWITCH' OR locale IS NOT NULL)
) PARTITION BY RANGE (occurred_at);

-- 幂等：同一租户、同一个幂等键、同一发生时刻只有一行（分区表的唯一键必须带分区键）
CREATE UNIQUE INDEX analytics_event_key_uq ON analytics_event (tenant_id, event_key, occurred_at) WHERE event_key IS NOT NULL;
CREATE INDEX analytics_event_by_type ON analytics_event (tenant_id, event_type, occurred_at);
CREATE INDEX analytics_event_by_post ON analytics_event (tenant_id, social_post_id, occurred_at) WHERE social_post_id IS NOT NULL;

COMMENT ON TABLE analytics_event IS 'G1 站点统计的事件明细（G1-01、G1-06）：按 occurred_at 的 UTC 月份分区；不存 IP 明文、不存 Cookie 标识、不存能识别个人的标识（G1-02）。买家端只能按列写入站点事件；也装 I7-04 注册漏斗的三种服务端事件（记在平台官网那个租户名下）。只增不改；明细保留 13 个月，到期整月删分区。子分区不单独登记、不单独授权，只经父表访问';
COMMENT ON COLUMN analytics_event.occurred_at IS '发生时刻，也是分区键。买家端写入时一律取入库时刻（没有这一列的写权限）；服务端事件与导入的事件写确定的发生时刻，重放时靠 (tenant_id, event_key, occurred_at) 去重';
COMMENT ON COLUMN analytics_event.event_key IS '幂等键：注册漏斗事件写 signup:/onboarding:/first_topup: 加新租户编号；从 Umami 导入的写它的事件编号。买家端不能填';
COMMENT ON COLUMN analytics_event.visitor_hash IS 'G1-02 访客去重：sha256(当日的盐 + 来源地址 + 浏览器标识)。盐每天更换且不落盘，原始地址不入库，次日起无法与任何人关联；不是 Cookie，也不是个人数据的明文';
COMMENT ON COLUMN analytics_event.channel IS '流量渠道（G2-02 拆分维度）：DIRECT 直接访问；ORGANIC_SEARCH 自然搜索；PAID 付费推广；SOCIAL 社媒；EMAIL 邮件；REFERRAL 其他网站引荐；OTHER 其他。由边缘按来源与推广参数归类';
COMMENT ON COLUMN analytics_event.referrer_host IS '来源网站的域名（小写）；完整的来源网址可能带个人数据，不存';
COMMENT ON COLUMN analytics_event.page_path IS '页面路径，不带查询串与锚点（查询串里可能有个人数据）；落地页维度取每位访客当天的第一条页面浏览';
COMMENT ON COLUMN analytics_event.locale IS '所在页面的语言；LOCALE_SWITCH 时是切换到的语言。取值与 packages/core 的 SITE_LOCALES 一致';

-- ---------------------------------------------------------------------
-- 2. 保护：商户只读本租户；只增不改；买家端只按列写入站点事件
-- ---------------------------------------------------------------------
SELECT app_secure_tenant_table('analytics_event', 'SELECT');
SELECT app_make_append_only('analytics_event');
GRANT INSERT (tenant_id, event_type, visitor_hash, channel, referrer_host, utm, page_path, locale, country,
              product_id, asset_id, social_post_id)
  ON analytics_event TO app_public;
-- 列级授权已经挡住了 occurred_at、event_key、id；策略再限定当前租户、只能是站点事件
CREATE POLICY public_track ON analytics_event FOR INSERT TO app_public
  WITH CHECK (tenant_id = app_tenant_id()
              AND event_type IN ('PAGE_VIEW', 'PRODUCT_VIEW', 'FILE_DOWNLOAD', 'FORM_START', 'FORM_SUBMIT',
                                 'WHATSAPP_CLICK', 'EMAIL_CLICK', 'PHONE_CLICK', 'LOCALE_SWITCH')
              AND event_key IS NULL);

-- ---------------------------------------------------------------------
-- 3. 分区维护
-- ---------------------------------------------------------------------
-- 建某一个月（p_month 所在的 UTC 月）的分区；已存在就直接返回名字。只给库所有者用（迁移、下面的维护函数）
CREATE FUNCTION analytics_event_create_partition(p_month date) RETURNS text
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_start date := date_trunc('month', p_month)::date;
  v_name  text := 'analytics_event_' || to_char(date_trunc('month', p_month), 'YYYY_MM');
  v_oid   oid;
BEGIN
  IF p_month IS NULL THEN RAISE EXCEPTION '要给出月份'; END IF;
  SELECT c.oid INTO v_oid FROM pg_class c WHERE c.relname = v_name AND c.relnamespace = 'public'::regnamespace;
  IF v_oid IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM pg_inherits i WHERE i.inhrelid = v_oid AND i.inhparent = 'analytics_event'::regclass) THEN
      RAISE EXCEPTION '已有一张名为 % 的表，但它不是 analytics_event 的分区', v_name;
    END IF;
    RETURN v_name;
  END IF;
  -- 边界写成带 +00 的绝对时刻：分区按 UTC 月份切，与会话时区无关
  EXECUTE format('CREATE TABLE %I PARTITION OF analytics_event FOR VALUES FROM (%L) TO (%L)',
                 v_name, to_char(v_start, 'YYYY-MM-DD') || ' 00:00:00+00',
                 to_char(v_start + interval '1 month', 'YYYY-MM-DD') || ' 00:00:00+00');
  -- 行级触发器（只增不改）会从父表自动带到分区；语句级的 TRUNCATE 拦截不会，逐个分区补上
  EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION forbid_truncate()',
                 v_name || '_no_truncate', v_name);
  EXECUTE format('COMMENT ON TABLE %I IS %L', v_name,
                 'G1 analytics_event 的月分区（' || to_char(v_start, 'YYYY-MM') || '，UTC）。不单独登记、不单独授权，只经父表访问');
  RETURN v_name;
END $$;
REVOKE ALL ON FUNCTION analytics_event_create_partition(date) FROM PUBLIC;
COMMENT ON FUNCTION analytics_event_create_partition(date) IS 'G1-06 建 p_month 所在 UTC 月份的 analytics_event 分区（已存在则直接返回分区名）。只给库所有者用';

-- 确保当前 UTC 月和之后 p_months_ahead 个月的分区都在；返回这次新建了几个。由平台的定时任务每天调用
CREATE FUNCTION analytics_event_ensure_partitions(p_months_ahead int DEFAULT 2) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_first date := date_trunc('month', now() AT TIME ZONE 'UTC')::date;
  v_month date;
  v_created int := 0;
BEGIN
  IF p_months_ahead IS NULL OR p_months_ahead < 0 OR p_months_ahead > 12 THEN
    RAISE EXCEPTION '提前建分区的月数应在 0 到 12 之间：%', p_months_ahead;
  END IF;
  FOR i IN 0..p_months_ahead LOOP
    v_month := (v_first + make_interval(months => i))::date;
    IF NOT EXISTS (SELECT 1 FROM pg_class c
                   WHERE c.relname = 'analytics_event_' || to_char(v_month, 'YYYY_MM') AND c.relnamespace = 'public'::regnamespace) THEN
      PERFORM analytics_event_create_partition(v_month);
      v_created := v_created + 1;
    END IF;
  END LOOP;
  RETURN v_created;
END $$;
REVOKE ALL ON FUNCTION analytics_event_ensure_partitions(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION analytics_event_ensure_partitions(int) TO app_platform;
COMMENT ON FUNCTION analytics_event_ensure_partitions(int) IS 'G1-06 建当前 UTC 月和之后 p_months_ahead 个月（默认 2，最多 12）的 analytics_event 分区，返回新建的个数；可重复调用。以库所有者身份执行，只授权给 app_platform（定时任务每天调用）';

-- 删掉整月都已超过保留期的分区：保留当前月之前的 p_keep_months 个整月（不得少于 13，共用规范 5.5），返回删掉的分区名
CREATE FUNCTION analytics_event_drop_expired_partitions(p_keep_months int DEFAULT 13) RETURNS text[]
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_cutoff  date;
  v_dropped text[] := '{}';
  r record;
BEGIN
  IF p_keep_months IS NULL OR p_keep_months < 13 THEN
    RAISE EXCEPTION '统计明细至少保留 13 个月：%', p_keep_months;
  END IF;
  v_cutoff := (date_trunc('month', now() AT TIME ZONE 'UTC') - make_interval(months => p_keep_months))::date;
  FOR r IN
    SELECT c.relname::text AS name, to_date(substr(c.relname, 17), 'YYYY_MM') AS month
      FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
     WHERE i.inhparent = 'analytics_event'::regclass AND c.relname ~ '^analytics_event_[0-9]{4}_[0-9]{2}$'
     ORDER BY 2
  LOOP
    -- 分区的上界不晚于截止月的月初，才算整月过期
    IF (r.month + interval '1 month')::date <= v_cutoff THEN
      EXECUTE format('DROP TABLE %I', r.name);
      v_dropped := v_dropped || r.name;
    END IF;
  END LOOP;
  RETURN v_dropped;
END $$;
REVOKE ALL ON FUNCTION analytics_event_drop_expired_partitions(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION analytics_event_drop_expired_partitions(int) TO app_platform;
COMMENT ON FUNCTION analytics_event_drop_expired_partitions(int) IS 'G1-06、I5-08 明细保留期：删掉整月都早于“当前 UTC 月往前 p_keep_months 个月”的分区（p_keep_months 不得少于 13），返回删掉的分区名；调用方据此写删除记录。以库所有者身份执行，只授权给 app_platform';

-- 预建当前月和后两个月
SELECT analytics_event_ensure_partitions(2);

-- ---------------------------------------------------------------------
-- 4. analytics_daily：日汇总
-- ---------------------------------------------------------------------
CREATE TABLE analytics_daily (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  day             date NOT NULL,                                       -- UTC 日期，与事件分区同一口径
  metric          text NOT NULL CHECK (metric IN (
                    -- 由事件明细汇总（G1-05）
                    'PAGEVIEWS', 'VISITORS', 'PRODUCT_VIEWS', 'FILE_DOWNLOADS', 'FORM_STARTS', 'FORM_SUBMITS',
                    'WHATSAPP_CLICKS', 'EMAIL_CLICKS', 'PHONE_CLICKS', 'LOCALE_SWITCHES',
                    -- 由询盘、报价、收款汇总（G1-05 询盘数与转化率；G2-01 漏斗的后三步）
                    'INQUIRIES', 'VALID_INQUIRIES', 'QUOTES_SENT', 'PAYMENTS_SUCCEEDED',
                    -- I7-04 注册漏斗（只出现在平台官网那个租户名下）
                    'SIGNUPS', 'ONBOARDINGS_COMPLETED', 'FIRST_TOPUPS')),
  dimension       text NOT NULL DEFAULT 'TOTAL' CHECK (dimension IN (
                    'TOTAL', 'CHANNEL', 'REFERRER', 'UTM_SOURCE', 'UTM_CAMPAIGN', 'COUNTRY', 'PRODUCT', 'LANDING_PAGE', 'POST', 'LOCALE')),
  dimension_value text NOT NULL DEFAULT '',
  value           bigint NOT NULL CHECK (value >= 0),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, day, metric, dimension, dimension_value),         -- 汇总任务按这个键 upsert，重跑不重复
  UNIQUE (tenant_id, id),
  CONSTRAINT analytics_daily_total_shape CHECK ((dimension = 'TOTAL') = (dimension_value = '')),
  CONSTRAINT analytics_daily_dimension_value_shape CHECK (CASE dimension
    WHEN 'TOTAL'        THEN true
    WHEN 'CHANNEL'      THEN dimension_value IN ('DIRECT', 'ORGANIC_SEARCH', 'PAID', 'SOCIAL', 'EMAIL', 'REFERRAL', 'OTHER')
    WHEN 'REFERRER'     THEN dimension_value ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' AND length(dimension_value) <= 253
    WHEN 'COUNTRY'      THEN dimension_value ~ '^[A-Z]{2}$'
    WHEN 'PRODUCT'      THEN dimension_value ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    WHEN 'POST'         THEN dimension_value ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    WHEN 'LANDING_PAGE' THEN dimension_value ~ '^/[^?#[:space:]]*$' AND length(dimension_value) <= 1024
    WHEN 'LOCALE'       THEN dimension_value IN ('en', 'zh-CN', 'zh-TW', 'es', 'de', 'fr', 'pt', 'ar', 'ru', 'ja', 'vi', 'id', 'ms', 'th', 'ko')
    ELSE length(dimension_value) BETWEEN 1 AND 200                        -- UTM_SOURCE、UTM_CAMPAIGN
  END)
);
CREATE INDEX analytics_daily_by_metric ON analytics_daily (tenant_id, metric, dimension, day);
CREATE TRIGGER analytics_daily_touch BEFORE UPDATE ON analytics_daily FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

COMMENT ON TABLE analytics_daily IS 'G1 统计日汇总（G1-05、G1-06）：一行是一个租户一天（UTC）的一个指标在一个维度取值上的数。看板、漏斗与拆分维度（G2）、社媒平台对比（G3-04）、周报（G4）都读它。商户只读，平台汇总任务按唯一键 upsert；明细过了保留期之后只留这里的汇总';
COMMENT ON COLUMN analytics_daily.metric IS 'PAGEVIEWS 浏览量；VISITORS 当天去重访客数（访客哈希每日换盐，跨天不能相加去重）；其余站点事件按次计；INQUIRIES 询盘数；VALID_INQUIRIES 有效询盘（非垃圾、非测试）；QUOTES_SENT 发出的报价；PAYMENTS_SUCCEEDED 成功的收款；SIGNUPS、ONBOARDINGS_COMPLETED、FIRST_TOPUPS 是 I7-04 注册漏斗的三步';
COMMENT ON COLUMN analytics_daily.dimension IS '拆分维度（G2-02）：TOTAL 不拆；CHANNEL 渠道；REFERRER 来源域名；UTM_SOURCE、UTM_CAMPAIGN 推广参数；COUNTRY 国家；PRODUCT 产品编号；LANDING_PAGE 落地页路径；POST 帖子编号；LOCALE 页面语言';
COMMENT ON COLUMN analytics_daily.dimension_value IS 'TOTAL 时为空串；其余按维度约束写法（国家两位大写、产品与帖子是 UUID、落地页是不带查询串的路径）';

SELECT app_secure_tenant_table('analytics_daily', 'SELECT');

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('analytics_event', 'TENANT', 'G1', true, true, '按 UTC 月份分区的事件明细，子分区不单独登记；买家端只能按列 INSERT 站点事件；只增不改，保留 13 个月后整月删分区'),
  ('analytics_daily', 'TENANT', 'G1', false, false, '统计日汇总；商户只读，平台汇总任务按唯一键 upsert');
