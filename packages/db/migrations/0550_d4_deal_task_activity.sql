-- =====================================================================
-- 0550_d4_deal_task_activity.sql · D4 客户与线索（二）：商机、任务、时间线
-- 模块卡“数据”：deal、task、activity（共用规范 §4“新增 contact、company、deal、task、activity”）。
--   * deal      D4-02 阶段、预计金额（最小货币单位 + 币种）、下次跟进日期、成交或流失原因。
--               阶段的取值规格没写，packages/core 也没有商机的状态机：暂按询盘状态机的业务阶段取（去掉“垃圾”），见结果里的待定问题。
--   * task      D4-04 给自己或同事建任务，到期推送；D3-09 回复发出后 3、7、14 天没有后续时，系统按幂等键建“跟进”任务并给出跟进草稿。
--   * activity  D4-03 时间线：询盘、回复、报价、收款、备注（另加聊天）按时间排列。商户只能加不能改不能删；
--               随联系人、公司、商机、询盘、代发邮件、会话一起删除（D4-08 按买家删除数据时整条时间线跟着走）。
--               由事件投影生成的行带事件编号，重复投递只记一次。报价、收款两列指向 E 域的表，外键集成时加。
-- 负责人、执行人指向本租户成员（membership）：成员被移除时置空，不会挂在一个已经不在这个租户的人名下。
-- =====================================================================

-- ---------- 1. deal：商机 ----------
CREATE TABLE deal (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  title               text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  stage               text NOT NULL DEFAULT 'NEW' CHECK (stage IN ('NEW', 'IN_PROGRESS', 'QUOTED', 'NEGOTIATING', 'WON', 'LOST')),
  amount_minor        bigint CHECK (amount_minor >= 0),                 -- 预计金额，最小货币单位
  currency            text CHECK (currency ~ '^[A-Z]{3}$'),
  next_follow_up_on   date,                                             -- 下次跟进日期
  close_reason        text CHECK (btrim(close_reason) <> '' AND length(close_reason) <= 1000),  -- 成交或流失原因
  closed_at           timestamptz,
  contact_id          uuid,
  company_id          uuid,
  inquiry_id          uuid,                                             -- 由哪条询盘转来
  owner_membership_id uuid,                                             -- 负责的成员
  created_by          uuid REFERENCES user_account(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES contact (tenant_id, id) ON DELETE SET NULL (contact_id),
  FOREIGN KEY (tenant_id, company_id) REFERENCES company (tenant_id, id) ON DELETE SET NULL (company_id),
  FOREIGN KEY (tenant_id, inquiry_id) REFERENCES inquiry (tenant_id, id) ON DELETE SET NULL (inquiry_id),
  FOREIGN KEY (tenant_id, owner_membership_id) REFERENCES membership (tenant_id, id) ON DELETE SET NULL (owner_membership_id),
  CONSTRAINT deal_amount_has_currency CHECK ((amount_minor IS NULL) = (currency IS NULL)),
  CONSTRAINT deal_closed_shape CHECK ((stage IN ('WON', 'LOST')) = (closed_at IS NOT NULL)),
  CONSTRAINT deal_reason_only_when_closed CHECK (close_reason IS NULL OR stage IN ('WON', 'LOST'))
);
CREATE INDEX deal_pipeline ON deal (tenant_id, stage, updated_at DESC);
CREATE INDEX deal_by_contact ON deal (tenant_id, contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX deal_by_owner ON deal (tenant_id, owner_membership_id, next_follow_up_on);

-- 成交、流失的时间由阶段变化来盖；重新打开时清掉结束时间与原因
CREATE FUNCTION trg_deal_closed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.closed_at := CASE WHEN NEW.stage IN ('WON', 'LOST') THEN now() END;
  ELSIF NEW.stage IS DISTINCT FROM OLD.stage THEN
    IF NEW.stage IN ('WON', 'LOST') THEN
      NEW.closed_at := now();
    ELSE
      NEW.closed_at := NULL;
      NEW.close_reason := NULL;
    END IF;
  ELSE
    NEW.closed_at := OLD.closed_at;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION '商机的创建时间不可改';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER deal_closed BEFORE INSERT OR UPDATE ON deal
  FOR EACH ROW EXECUTE FUNCTION trg_deal_closed();
CREATE TRIGGER deal_touch_updated_at BEFORE UPDATE ON deal
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

COMMENT ON TABLE deal IS 'D4 商机（D4-02）：阶段、预计金额（最小货币单位 + 币种）、下次跟进日期、成交或流失原因；可关联联系人、公司、来源询盘，负责人是本租户成员。G2 漏斗读阶段';
COMMENT ON COLUMN deal.stage IS 'NEW 新 → IN_PROGRESS 跟进中 → QUOTED 已报价 → NEGOTIATING 洽谈中 → WON 成交 / LOST 流失。规格未定义取值，暂与询盘状态机的业务阶段一致；packages/core 尚无对应状态机';
COMMENT ON COLUMN deal.title IS '商机名称（例如“500 个吸顶灯”）；不要写买家个人信息';

SELECT app_secure_tenant_table('deal');

-- ---------- 2. task：任务与提醒 ----------
CREATE TABLE task (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id              uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  kind                   text NOT NULL DEFAULT 'TODO' CHECK (kind IN ('TODO', 'FOLLOW_UP')),   -- FOLLOW_UP：D3-09 系统建的跟进提醒
  title                  text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 300),
  description            text CHECK (length(description) <= 5000),
  status                 text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'DONE', 'CANCELLED')),
  due_at                 timestamptz,                                    -- 到期推送（A6）
  assignee_membership_id uuid,                                           -- 给自己或同事
  contact_id             uuid,
  deal_id                uuid,
  inquiry_id             uuid,
  idempotency_key        text CHECK (idempotency_key ~ '^[A-Za-z0-9_.:-]{16,128}$'),  -- 系统建的任务带，例如 followup:<代发邮件>:7d
  completed_at           timestamptz,
  created_by             uuid REFERENCES user_account(id),               -- 系统建的为空
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CONSTRAINT task_idempotency_uq UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, assignee_membership_id) REFERENCES membership (tenant_id, id) ON DELETE SET NULL (assignee_membership_id),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES contact (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, deal_id) REFERENCES deal (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, inquiry_id) REFERENCES inquiry (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT task_done_shape CHECK ((status = 'DONE') = (completed_at IS NOT NULL)),
  CONSTRAINT task_follow_up_has_inquiry CHECK (kind <> 'FOLLOW_UP' OR inquiry_id IS NOT NULL)
);
CREATE INDEX task_my_list ON task (tenant_id, assignee_membership_id, status, due_at);
CREATE INDEX task_due_open ON task (due_at) WHERE status = 'OPEN' AND due_at IS NOT NULL;
CREATE INDEX task_by_contact ON task (tenant_id, contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX task_by_deal ON task (tenant_id, deal_id) WHERE deal_id IS NOT NULL;
CREATE INDEX task_by_inquiry ON task (tenant_id, inquiry_id) WHERE inquiry_id IS NOT NULL;

CREATE FUNCTION trg_task_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.completed_at := CASE WHEN NEW.status = 'DONE' THEN now() END;
    RETURN NEW;
  END IF;
  IF ROW(NEW.tenant_id, NEW.kind, NEW.created_by, NEW.created_at) IS DISTINCT FROM ROW(OLD.tenant_id, OLD.kind, OLD.created_by, OLD.created_at)
     OR (OLD.idempotency_key IS NOT NULL AND NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key) THEN
    RAISE EXCEPTION '任务的类型、创建人、幂等键写定后不可改';
  END IF;
  NEW.completed_at := CASE
    WHEN NEW.status IS NOT DISTINCT FROM OLD.status THEN OLD.completed_at
    WHEN NEW.status = 'DONE' THEN now()
  END;
  RETURN NEW;
END $$;
CREATE TRIGGER task_guard BEFORE INSERT OR UPDATE ON task
  FOR EACH ROW EXECUTE FUNCTION trg_task_guard();
CREATE TRIGGER task_touch_updated_at BEFORE UPDATE ON task
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

COMMENT ON TABLE task IS 'D4 任务与提醒（D4-04）：给自己或同事建，到期推送；D3-09 回复发出后 3、7、14 天没有后续，系统按幂等键建“跟进”任务。随联系人、商机、询盘删除';
COMMENT ON COLUMN task.description IS 'PII：可能写到买家个人信息';

SELECT app_secure_tenant_table('task');

-- ---------- 3. activity：客户时间线 ----------
CREATE TABLE activity (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  kind                text NOT NULL CHECK (kind IN ('INQUIRY', 'REPLY', 'QUOTE', 'PAYMENT', 'NOTE', 'CHAT')),
  contact_id          uuid,                                    -- 时间线挂在谁名下：联系人、公司、商机至少一个
  company_id          uuid,
  deal_id             uuid,
  inquiry_id          uuid,
  outbound_message_id uuid,
  conversation_id     uuid,
  quote_id            uuid,                                    -- E 域 quote (tenant_id, id)，外键集成时加
  payment_request_id  uuid,                                    -- E 域 payment_request (tenant_id, id)，外键集成时加
  note                text CHECK (btrim(note) <> '' AND length(note) <= 5000),
  actor_type          text NOT NULL CHECK (actor_type IN ('USER', 'STAFF', 'AI', 'SYSTEM', 'BUYER', 'PROVIDER')),
  actor_id            uuid REFERENCES user_account(id),
  source_event_id     uuid,                                    -- 由事件投影生成时的事件编号：重复投递只记一次
  occurred_at         timestamptz NOT NULL DEFAULT now(),
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CONSTRAINT activity_source_event_uq UNIQUE (tenant_id, source_event_id),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES contact (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, company_id) REFERENCES company (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, deal_id) REFERENCES deal (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, inquiry_id) REFERENCES inquiry (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, outbound_message_id) REFERENCES outbound_message (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, conversation_id) REFERENCES conversation (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT activity_has_owner CHECK (num_nonnulls(contact_id, company_id, deal_id) > 0),
  -- 每一类记录必须指着它说的那件事（复制、用自己的邮件客户端发的回复没有代发记录，指着询盘）
  CONSTRAINT activity_kind_ref CHECK (CASE kind
    WHEN 'INQUIRY' THEN inquiry_id IS NOT NULL
    WHEN 'REPLY'   THEN outbound_message_id IS NOT NULL OR inquiry_id IS NOT NULL
    WHEN 'QUOTE'   THEN quote_id IS NOT NULL
    WHEN 'PAYMENT' THEN payment_request_id IS NOT NULL
    WHEN 'NOTE'    THEN note IS NOT NULL
    WHEN 'CHAT'    THEN conversation_id IS NOT NULL
  END),
  CONSTRAINT activity_person_has_id CHECK (actor_type NOT IN ('USER', 'STAFF') OR actor_id IS NOT NULL)
);
CREATE INDEX activity_contact_timeline ON activity (tenant_id, contact_id, occurred_at DESC) WHERE contact_id IS NOT NULL;
CREATE INDEX activity_company_timeline ON activity (tenant_id, company_id, occurred_at DESC) WHERE company_id IS NOT NULL;
CREATE INDEX activity_deal_timeline ON activity (tenant_id, deal_id, occurred_at DESC) WHERE deal_id IS NOT NULL;
CREATE INDEX activity_by_inquiry ON activity (tenant_id, inquiry_id) WHERE inquiry_id IS NOT NULL;
CREATE INDEX activity_by_outbound ON activity (tenant_id, outbound_message_id) WHERE outbound_message_id IS NOT NULL;
CREATE INDEX activity_by_conversation ON activity (tenant_id, conversation_id) WHERE conversation_id IS NOT NULL;
CREATE INDEX activity_by_quote ON activity (tenant_id, quote_id) WHERE quote_id IS NOT NULL;
CREATE INDEX activity_by_payment ON activity (tenant_id, payment_request_id) WHERE payment_request_id IS NOT NULL;

-- 任何角色都不能改已有的时间线；删除只随它挂靠的对象（外键级联）或由平台的保留期任务做
CREATE TRIGGER activity_no_update BEFORE UPDATE ON activity
  FOR EACH ROW EXECUTE FUNCTION forbid_update_delete();

COMMENT ON TABLE activity IS 'D4 客户时间线（D4-03）：询盘、回复、报价、收款、备注、聊天按时间排列。商户只能加不能改不能删；随联系人、公司、商机及所指的询盘、代发邮件、会话一起删除（D4-08）。事件投影生成的行按事件编号去重';
COMMENT ON COLUMN activity.note IS 'PII：备注正文，可能含买家个人信息';
COMMENT ON COLUMN activity.quote_id IS '指向 E 域 quote (tenant_id, id)，外键由集成迁移加（要用 ON DELETE CASCADE：本表不许 UPDATE，置空会被拦）';
COMMENT ON COLUMN activity.payment_request_id IS '指向 E 域 payment_request (tenant_id, id)，外键由集成迁移加（要用 ON DELETE CASCADE，理由同上）';

SELECT app_secure_tenant_table('activity', 'SELECT, INSERT');

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('deal', 'TENANT', 'D4', false, false, '商机：金额为最小货币单位 + 币种；负责人是本租户成员'),
  ('task', 'TENANT', 'D4', false, false, '任务与提醒，含 D3-09 的跟进任务（按幂等键只建一次）'),
  ('activity', 'TENANT', 'D4', false, false, '客户时间线：商户只有 SELECT、INSERT，任何角色不能 UPDATE；随挂靠对象级联删除，所以不登记为只增不改');
