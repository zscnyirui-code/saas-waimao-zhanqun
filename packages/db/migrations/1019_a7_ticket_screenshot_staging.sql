-- =====================================================================
-- 1019_a7_ticket_screenshot_staging.sql · A7-02 普通工单首条消息私有暂存已验证截图（A7-TICKET-SCREENSHOT-PG）
-- 依据：0140_a7_support.sql（ticket、ticket_message.attachments）、A7-02、I6-06（上传魔数与安全检查）。
--
-- 说明：
--   1. 新建租户级私有暂存截图表 ticket_screenshot_staging：仅允许平台验真入口（app_platform）在完成字节魔数、
--      MIME 白名单（image/png、image/jpeg、image/webp、image/gif）与大小上限（1 B .. 5 MiB）核验后写入；
--      app_user 无 INSERT / DELETE 权限，杜绝客户端自报元数据或任意对象键/外链伪造；
--   2. 严格绑定租户与提交人（tenant_id、uploaded_by），storage_key 限定在 tenants/<tenant_id>/(intake|assets)/ 私有前缀，
--      禁止协议头（http/https 等）、路径穿越（..）与反斜杠；
--   3. 商户角色（app_user）仅可读取本租户记录，并在建单同一事务内将归属本人、处于 VERIFIED、未过期且尚未消费的截图
--      一次性关联至新建普通工单及首条消息（consumed_ticket_id、consumed_message_id、consumed_at），消费后不可覆盖；
--   4. 启用并强制行级安全（app_secure_tenant_table），登记 table_registry（TENANT / A7）。
-- =====================================================================

CREATE TABLE ticket_screenshot_staging (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  uploaded_by         uuid NOT NULL REFERENCES user_account(id),
  storage_key         text NOT NULL CHECK (
                        length(storage_key) BETWEEN 1 AND 512
                        AND storage_key ~ '^tenants/[A-Za-z0-9._-]+/(intake|assets)/[A-Za-z0-9._-]+$'
                        AND position('..' in storage_key) = 0
                      ),
  mime_type           text NOT NULL CHECK (mime_type IN ('image/png', 'image/jpeg', 'image/webp', 'image/gif')),
  size_bytes          bigint NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
  sha256              char(64) NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  verification_status text NOT NULL DEFAULT 'VERIFIED' CHECK (verification_status IN ('PENDING', 'VERIFIED', 'REJECTED', 'EXPIRED')),
  expires_at          timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),
  consumed_ticket_id  uuid,
  consumed_message_id uuid,
  consumed_at         timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, storage_key),
  FOREIGN KEY (tenant_id, consumed_ticket_id) REFERENCES ticket (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, consumed_message_id) REFERENCES ticket_message (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT ticket_screenshot_staging_consumed_shape CHECK (
    (consumed_ticket_id IS NULL AND consumed_message_id IS NULL AND consumed_at IS NULL)
    OR (consumed_ticket_id IS NOT NULL AND consumed_message_id IS NOT NULL AND consumed_at IS NOT NULL)
  ),
  CONSTRAINT ticket_screenshot_staging_verified_only CHECK (
    consumed_ticket_id IS NULL OR verification_status = 'VERIFIED'
  )
);

CREATE INDEX ticket_screenshot_staging_owner_open
  ON ticket_screenshot_staging (tenant_id, uploaded_by, created_at DESC)
  WHERE consumed_ticket_id IS NULL;

COMMENT ON TABLE ticket_screenshot_staging IS 'A7-02 普通工单私有暂存已验证截图：仅平台验真后写入，商户本人在建单同事务一次性关联首条消息（1019）';
COMMENT ON COLUMN ticket_screenshot_staging.storage_key IS 'PII：截图对象私有存储键（禁止外链与跨租户前缀）';

CREATE FUNCTION trg_ticket_screenshot_staging_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF position('tenants/' || NEW.tenant_id::text || '/' in NEW.storage_key) <> 1 THEN
      RAISE EXCEPTION '暂存截图对象键必须归属当前租户私有前缀' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF ROW(NEW.id, NEW.tenant_id, NEW.uploaded_by, NEW.storage_key, NEW.mime_type, NEW.size_bytes, NEW.sha256, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.id, OLD.tenant_id, OLD.uploaded_by, OLD.storage_key, OLD.mime_type, OLD.size_bytes, OLD.sha256, OLD.created_at) THEN
    RAISE EXCEPTION '已验真暂存截图的归属、存储键、类型、大小与哈希不可篡改' USING ERRCODE = '42501';
  END IF;

  IF OLD.consumed_ticket_id IS NOT NULL AND
     ROW(NEW.consumed_ticket_id, NEW.consumed_message_id, NEW.consumed_at)
     IS DISTINCT FROM ROW(OLD.consumed_ticket_id, OLD.consumed_message_id, OLD.consumed_at) THEN
    RAISE EXCEPTION '暂存截图已关联工单，禁止重复消费或覆盖' USING ERRCODE = '23505';
  END IF;

  IF NEW.consumed_ticket_id IS NOT NULL AND OLD.consumed_ticket_id IS NULL THEN
    IF OLD.verification_status <> 'VERIFIED' THEN
      RAISE EXCEPTION '未通过服务端验真的暂存截图不可关联工单' USING ERRCODE = '23514';
    END IF;
    IF OLD.expires_at <= now() THEN
      RAISE EXCEPTION '已过期的暂存截图不可关联工单' USING ERRCODE = '23514';
    END IF;
    IF current_user = 'app_user' AND (OLD.tenant_id IS DISTINCT FROM app_tenant_id() OR OLD.uploaded_by IS DISTINCT FROM app_user_id()) THEN
      RAISE EXCEPTION '只能关联归属当前租户与提交人本人的暂存截图' USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END $$;

CREATE TRIGGER ticket_screenshot_staging_guard
  BEFORE INSERT OR UPDATE ON ticket_screenshot_staging
  FOR EACH ROW EXECUTE FUNCTION trg_ticket_screenshot_staging_guard();

SELECT app_secure_tenant_table('ticket_screenshot_staging', 'SELECT');
GRANT UPDATE (consumed_ticket_id, consumed_message_id, consumed_at) ON ticket_screenshot_staging TO app_user;

CREATE POLICY own_staged_screenshot_update ON ticket_screenshot_staging
  AS RESTRICTIVE FOR UPDATE TO app_user
  USING (tenant_id = app_tenant_id() AND uploaded_by = app_user_id())
  WITH CHECK (tenant_id = app_tenant_id() AND uploaded_by = app_user_id());

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('ticket_screenshot_staging', 'TENANT', 'A7', false, false, 'A7-02 普通工单私有暂存已验证截图：平台验真写入，本人建单同事务一次性消费关联');
