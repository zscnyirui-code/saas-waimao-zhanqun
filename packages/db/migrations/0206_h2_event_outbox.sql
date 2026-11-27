-- =====================================================================
-- 0206_h2_event_outbox.sql · 领域事件的发件箱（跨模块共用，由工作流这条线的投递器取走）
--
-- 信封与事件目录在 packages/core/src/events.ts；接口是 packages/core/src/ports.ts 的 EventOutbox：
-- 事件和业务变更在同一个事务里写入，由投递器异步送给订阅者（通知、统计、工作流、审计），至少一次；
-- 订阅者按事件编号去重。事件只带编号和少量枚举，不带个人数据和正文。
--
-- 四张表：
--   event_outbox             租户的事件。只增不改
--   event_delivery           每个租户事件一行的投递状态（待投递、已投递、放弃），投递器改它
--   platform_event_outbox    没有租户的平台级事件（信封的 tenant_id 为空，例如全平台暂停自动化）。只增不改
--   platform_event_delivery  平台级事件的投递状态
--
-- 取舍一：投递状态另建表，不放在事件表上。
--   事件表因此可以真正只增不改（任何应用角色都没有改、删权限，另有触发器兜底），
--   被全库不变量逐表核对；会变的投递状态放在一张窄表里，投递器频繁更新它不会让事件表膨胀，
--   投完的状态行可以放心清理。代价是每个事件多写一行，由触发器在同一个事务里写，不会漏。
-- 取舍二：平台级事件单独两张表，不和租户事件放在一起。
--   租户表要求 tenant_id 非空（保护函数和不变量都这样要求），而平台级事件没有租户；
--   商户请求要在自己的事务里写事件，所以租户事件必须是商户角色可写的租户表。两者放不进一张表。
-- 投递顺序：按 seq。seq 在写入时取号，不是提交顺序，所以投递器不能用“大于上次的 seq”做游标，
-- 而是取“状态为 PENDING 的、seq 最小的”；晚提交的小号事件不会被跳过。
-- 保留与清理：共用规范 5.5 没有列事件的保留期。投完的投递状态行可以随时清；事件行只增不改，
-- 应用角色删不掉，到期清理（以及租户下线 90 天后的彻底删除）要走专门的保留期任务，期限待定。
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. event_outbox
-- ---------------------------------------------------------------------
CREATE TABLE event_outbox (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),   -- 事件编号（信封的 id），订阅者按它去重；重复写入同一个编号会被拒绝
  tenant_id   uuid NOT NULL REFERENCES tenant(id),          -- 只增不改的表不随租户级联删除
  seq         bigint GENERATED ALWAYS AS IDENTITY UNIQUE,   -- 投递顺序
  type        text NOT NULL CHECK (type ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),   -- 事件目录的键，如 fact.confirmed
  occurred_at timestamptz NOT NULL,
  actor_type  text NOT NULL CHECK (actor_type IN ('USER', 'STAFF', 'AI', 'SYSTEM', 'BUYER', 'PROVIDER')),
  actor_id    text CHECK (length(actor_id) BETWEEN 1 AND 120),   -- USER、STAFF 是账号编号；AI 是任务键；PROVIDER 是外部系统的代码；SYSTEM、BUYER 为空
  payload     jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
COMMENT ON TABLE event_outbox IS 'H2 领域事件发件箱（跨模块共用）：事件与业务变更同一事务写入，投递器按 seq 取走，至少一次。只增不改；不带个人数据和正文。事件目录由 packages/core 的 EVENTS 定义，这里只约束格式';
SELECT app_secure_tenant_table('event_outbox', 'SELECT, INSERT');
SELECT app_make_append_only('event_outbox');

-- ---------------------------------------------------------------------
-- 2. event_delivery
-- ---------------------------------------------------------------------
CREATE TABLE event_delivery (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  event_id        uuid NOT NULL UNIQUE,
  seq             bigint NOT NULL,              -- 与 event_outbox.seq 相同，由数据库填：投递器按它排序，不用回表
  status          text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'DELIVERED', 'DEAD')),
  attempts        int NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error      text,                         -- 不放事件内容，只放投递失败的原因
  delivered_at    timestamptz,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, event_id) REFERENCES event_outbox (tenant_id, id) ON DELETE CASCADE,
  CHECK ((status = 'DELIVERED') = (delivered_at IS NOT NULL))
);
CREATE INDEX event_delivery_pending ON event_delivery (seq) WHERE status = 'PENDING';
COMMENT ON TABLE event_delivery IS 'H2 租户事件的投递状态：每个事件一行，随事件写入自动生成。PENDING 待投递 / DELIVERED 已投递 / DEAD 重试用尽、等人处理。商户角色只能随事件生成它，不能改、不能删；投递器用运营角色更新';
SELECT app_secure_tenant_table('event_delivery', 'SELECT, INSERT');
CREATE TRIGGER event_delivery_touch BEFORE UPDATE ON event_delivery
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------
-- 3. platform_event_outbox、platform_event_delivery
-- ---------------------------------------------------------------------
CREATE TABLE platform_event_outbox (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq         bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  type        text NOT NULL CHECK (type ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  occurred_at timestamptz NOT NULL,
  actor_type  text NOT NULL CHECK (actor_type IN ('USER', 'STAFF', 'AI', 'SYSTEM', 'BUYER', 'PROVIDER')),
  actor_id    text CHECK (length(actor_id) BETWEEN 1 AND 120),
  payload     jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  created_at  timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE platform_event_outbox IS 'H2 平台级领域事件的发件箱：信封里 tenant_id 为空的事件（如全平台暂停自动化）。只增不改；商户不可见，只有运营角色能写';
SELECT app_secure_platform_table('platform_event_outbox');
SELECT app_make_append_only('platform_event_outbox');

CREATE TABLE platform_event_delivery (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id        uuid NOT NULL UNIQUE REFERENCES platform_event_outbox(id) ON DELETE CASCADE,
  seq             bigint NOT NULL,
  status          text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'DELIVERED', 'DEAD')),
  attempts        int NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error      text,
  delivered_at    timestamptz,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'DELIVERED') = (delivered_at IS NOT NULL))
);
CREATE INDEX platform_event_delivery_pending ON platform_event_delivery (seq) WHERE status = 'PENDING';
COMMENT ON TABLE platform_event_delivery IS 'H2 平台级事件的投递状态：每个事件一行，随事件写入自动生成。商户不可见';
SELECT app_secure_platform_table('platform_event_delivery');
CREATE TRIGGER platform_event_delivery_touch BEFORE UPDATE ON platform_event_delivery
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ---------------------------------------------------------------------
-- 4. 事件写入时，在同一个事务里生成它的投递状态行
-- ---------------------------------------------------------------------
CREATE FUNCTION trg_event_outbox_enqueue() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'event_outbox' THEN
    INSERT INTO event_delivery (tenant_id, event_id, seq) VALUES (NEW.tenant_id, NEW.id, NEW.seq);
  ELSE
    INSERT INTO platform_event_delivery (event_id, seq) VALUES (NEW.id, NEW.seq);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER event_outbox_enqueue AFTER INSERT ON event_outbox
  FOR EACH ROW EXECUTE FUNCTION trg_event_outbox_enqueue();
CREATE TRIGGER platform_event_outbox_enqueue AFTER INSERT ON platform_event_outbox
  FOR EACH ROW EXECUTE FUNCTION trg_event_outbox_enqueue();

-- 投递状态行只能以“待投递”的初始状态生成，seq 以事件表为准：
-- 商户角色有它的 INSERT 权限（上面的触发器以写事件的角色执行），但造不出一条“已投递”的行来压住事件
CREATE FUNCTION trg_event_delivery_init() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s bigint;
BEGIN
  IF NEW.status <> 'PENDING' OR NEW.attempts <> 0 OR NEW.delivered_at IS NOT NULL OR NEW.last_error IS NOT NULL THEN
    RAISE EXCEPTION '投递状态行只能以待投递的初始状态生成' USING ERRCODE = 'P0001';
  END IF;
  IF TG_TABLE_NAME = 'event_delivery' THEN
    SELECT o.seq INTO s FROM event_outbox o WHERE o.id = NEW.event_id;
  ELSE
    SELECT o.seq INTO s FROM platform_event_outbox o WHERE o.id = NEW.event_id;
  END IF;
  IF s IS NULL THEN
    RAISE EXCEPTION '事件 % 不存在，或当前角色看不到它', NEW.event_id USING ERRCODE = 'foreign_key_violation';
  END IF;
  NEW.seq := s;
  RETURN NEW;
END $$;
CREATE TRIGGER event_delivery_init BEFORE INSERT ON event_delivery
  FOR EACH ROW EXECUTE FUNCTION trg_event_delivery_init();
CREATE TRIGGER platform_event_delivery_init BEFORE INSERT ON platform_event_delivery
  FOR EACH ROW EXECUTE FUNCTION trg_event_delivery_init();

-- ---------------------------------------------------------------------
-- 登记
-- ---------------------------------------------------------------------
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('event_outbox',            'TENANT',   'H2', true,  false, '领域事件发件箱，跨模块共用；只增不改'),
  ('event_delivery',          'TENANT',   'H2', false, false, '租户事件的投递状态；商户角色只能随事件生成，不能改删'),
  ('platform_event_outbox',   'PLATFORM', 'H2', true,  false, '平台级事件（没有租户）的发件箱；只增不改；商户不可见'),
  ('platform_event_delivery', 'PLATFORM', 'H2', false, false, '平台级事件的投递状态；商户不可见');
