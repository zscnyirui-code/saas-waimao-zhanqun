-- =====================================================================
-- 1203_d1_inquiry_sender_block.sql · D2-03 标垃圾时屏蔽来源
-- 成员屏蔽的邮箱或域名按租户保存；之后从该来源进来的询盘直接进垃圾箱。
-- =====================================================================

CREATE TABLE inquiry_sender_block (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('EMAIL', 'DOMAIN')),
  value      text NOT NULL CHECK (value = lower(value) AND length(value) BETWEEN 1 AND 320),
  inquiry_id uuid,                                   -- 从哪条询盘屏蔽的：撤销时按它删；询盘清理后屏蔽保留
  created_by uuid NOT NULL REFERENCES user_account(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, kind, value, inquiry_id),
  FOREIGN KEY (tenant_id, inquiry_id) REFERENCES inquiry (tenant_id, id) ON DELETE SET NULL (inquiry_id)
);
COMMENT ON TABLE inquiry_sender_block IS 'D2 询盘来源屏蔽名单（按租户）。清理依据：租户存续期间保留，成员撤销或放行时删除';
COMMENT ON COLUMN inquiry_sender_block.value IS 'PII：被屏蔽的邮箱或域名（小写）';

SELECT app_secure_tenant_table('inquiry_sender_block', 'SELECT, INSERT, DELETE');
CREATE POLICY merchant_insert_by_self ON inquiry_sender_block AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (tenant_id = app_tenant_id() AND created_by = app_user_id());

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('inquiry_sender_block', 'TENANT', 'D2', false, false, '询盘来源屏蔽名单：邮箱或域名；买家端无任何权限');

-- 买家端角色读不到名单，入口处的判定由属主为 app_platform 的触发器完成，只看本行的租户。
-- 成员手工录入与展会录入不受影响。
CREATE FUNCTION trg_inquiry_apply_sender_block() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_email text := lower(btrim(NEW.buyer_email));
BEGIN
  IF v_email IS NOT NULL AND NOT coalesce(NEW.is_test, false) AND NEW.channel NOT IN ('MANUAL', 'TRADE_SHOW')
     AND EXISTS (
       SELECT 1 FROM inquiry_sender_block b
        WHERE b.tenant_id = NEW.tenant_id
          AND ((b.kind = 'EMAIL' AND b.value = v_email) OR (b.kind = 'DOMAIN' AND b.value = split_part(v_email, '@', 2)))
     ) THEN
    NEW.status := 'SPAM';
  END IF;
  RETURN NEW;
END $$;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION trg_inquiry_apply_sender_block() OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
CREATE TRIGGER inquiry_apply_sender_block BEFORE INSERT ON inquiry
  FOR EACH ROW EXECUTE FUNCTION trg_inquiry_apply_sender_block();

-- 上面的触发器会把屏蔽来源的网站表单改成 SPAM，策略要放行；app_public 没有 status 列的写权限，自己给不了值。
ALTER POLICY public_submit ON inquiry
  WITH CHECK (tenant_id = app_tenant_id() AND channel = 'WEB_FORM' AND status IN ('NEW', 'SPAM')
              AND idempotency_key IS NOT NULL AND consent IS NOT NULL AND assignee_id IS NULL);
