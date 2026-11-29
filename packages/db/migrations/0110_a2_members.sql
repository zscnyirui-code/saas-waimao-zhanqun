-- =====================================================================
-- 0110_a2_members.sql · A2 组织、成员与权限
-- 模块卡“数据”：membership、role_grant、member_invite、support_access_grant；方案 §6“新增 support_access_grant”。
-- 另加一张 ownership_transfer：A2-04 的“双方确认加冷静期 24 小时”和 A1-08 的“冷静期 72 小时”要有地方落状态。
--
--   * membership.role 改成六个角色（packages/core/src/authz.ts 的 ROLES）；加停用状态；一个租户只有一个所有者。
--   * role_grant           单独授权给某个成员的权限（权限矩阵里“可授权”的格子，A2-07）。
--   * member_invite        邮箱邀请，7 天有效，只能用一次（A2-03）。
--   * support_access_grant 平台员工代入：平台只能申请，同意只能出自商户成员；默认只读，最长 2 小时（A2-08）。
--   * ownership_transfer   所有权转让与所有者失联后的恢复：冷静期由数据库计时，没到点完成不了。
-- 指向 ticket 的两个外键在 0140 里加（那时 ticket 才建）。
-- =====================================================================

-- ---------- membership ----------
DO $$
DECLARE
  c text;
  n int := 0;
BEGIN
  FOR c IN
    SELECT con.conname FROM pg_constraint con
    WHERE con.conrelid = 'membership'::regclass AND con.contype = 'c'
      AND con.conkey = ARRAY[(SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = con.conrelid AND a.attname = 'role')]
  LOOP
    EXECUTE format('ALTER TABLE membership DROP CONSTRAINT %I', c);
    n := n + 1;
  END LOOP;
  IF n <> 1 THEN RAISE EXCEPTION 'membership.role 上应当恰好有一条 CHECK 约束，实际找到 % 条', n; END IF;
END $$;
-- 旧的四个取值都在新的六个里，不需要映射数据
ALTER TABLE membership ADD CONSTRAINT membership_role_check
  CHECK (role IN ('OWNER', 'ADMIN', 'EDITOR', 'SALES', 'FINANCE', 'VIEWER'));

ALTER TABLE membership
  ADD COLUMN status       text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED')),
  ADD COLUMN suspended_at timestamptz,
  ADD COLUMN updated_at   timestamptz NOT NULL DEFAULT now();
ALTER TABLE membership ADD CONSTRAINT membership_suspended_has_time
  CHECK ((status = 'SUSPENDED') = (suspended_at IS NOT NULL));
-- 所有者不能被停用：否则这个租户就没人能管了
ALTER TABLE membership ADD CONSTRAINT membership_owner_always_active
  CHECK (role <> 'OWNER' OR status = 'ACTIVE');
-- 一个租户只有一个所有者；换人走所有权转让（先把旧所有者降级，再把新所有者升级，同一个事务）
CREATE UNIQUE INDEX membership_one_owner ON membership (tenant_id) WHERE role = 'OWNER';
CREATE INDEX membership_by_user ON membership (user_id);
CREATE TRIGGER membership_touch_updated_at BEFORE UPDATE ON membership
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

COMMENT ON TABLE membership IS 'A2 成员：谁在哪个租户里是什么角色。角色取值与 packages/core 的 ROLES 一致；一个租户只有一个所有者';
COMMENT ON COLUMN membership.role IS 'A2-01 OWNER 所有者；ADMIN 管理员；EDITOR 编辑；SALES 业务；FINANCE 财务；VIEWER 只读';
COMMENT ON COLUMN membership.status IS 'A1-13 SUSPENDED 表示成员被停用：1 分钟内其会话失效，进不了这个租户';

-- 认证流程只能读“当前用户自己的”成员关系：登录后列出他属于哪些租户（A2-05）
CREATE POLICY auth_own ON membership FOR SELECT TO app_auth USING (user_id = app_user_id());
GRANT SELECT ON membership TO app_auth;

-- ---------- role_grant：单独授权 ----------
CREATE TABLE role_grant (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  membership_id uuid NOT NULL,
  permission    text NOT NULL CHECK (permission IN (
                  'member.manage', 'wallet.manage', 'fact.manage', 'product.manage', 'page.edit', 'site.publish',
                  'domain.manage', 'inquiry.view', 'inquiry.reply', 'inquiry.export', 'quote.create', 'quote.send',
                  'psp.manage', 'payment_request.create', 'refund.create', 'payment.reconcile', 'social.connect',
                  'autopilot.grant', 'content_plan.manage', 'kyb.manage', 'audit.view', 'tenant.delete_export')),
  granted_by    uuid NOT NULL REFERENCES user_account(id),
  granted_at    timestamptz NOT NULL DEFAULT now(),
  revoked_at    timestamptz,
  revoked_by    uuid REFERENCES user_account(id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, membership_id) REFERENCES membership (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT role_grant_revoked_by_whom CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))
);
-- 同一个成员的同一项权限，同时只有一条有效的授权
CREATE UNIQUE INDEX role_grant_one_active ON role_grant (membership_id, permission) WHERE revoked_at IS NULL;
CREATE INDEX role_grant_by_member ON role_grant (tenant_id, membership_id);

COMMENT ON TABLE role_grant IS 'A2-07 单独授权：所有者或管理员把权限矩阵里“可授权”的权限（发布网站、批准报价等）授给某个成员。未撤销的记录才算数；撤销后不能恢复，要重新授';
COMMENT ON COLUMN role_grant.permission IS '取值与 packages/core 的 PERMISSIONS 一致；哪些权限对哪些角色可授权由 PERMISSION_MATRIX 决定，不在库里';

CREATE FUNCTION trg_role_grant_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.tenant_id, NEW.membership_id, NEW.permission, NEW.granted_by, NEW.granted_at)
     IS DISTINCT FROM ROW(OLD.tenant_id, OLD.membership_id, OLD.permission, OLD.granted_by, OLD.granted_at) THEN
    RAISE EXCEPTION '授权记录的内容不可改，只能撤销';
  END IF;
  IF OLD.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION '已撤销的授权不能恢复，要重新授权';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER role_grant_guard BEFORE UPDATE ON role_grant
  FOR EACH ROW EXECUTE FUNCTION trg_role_grant_guard();

SELECT app_secure_tenant_table('role_grant', 'SELECT, INSERT, UPDATE');

-- ---------- member_invite：邀请成员 ----------
CREATE TABLE member_invite (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  email       text NOT NULL CHECK (email = lower(email) AND email LIKE '%_@_%'),
  role        text NOT NULL CHECK (role IN ('ADMIN', 'EDITOR', 'SALES', 'FINANCE', 'VIEWER')),   -- 所有者不靠邀请产生
  token_hash  bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),                       -- 邀请链接里令牌的 SHA-256
  invited_by  uuid NOT NULL REFERENCES user_account(id),
  status      text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ACCEPTED', 'REVOKED', 'EXPIRED')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL DEFAULT (now() + interval '168 hours'),                           -- 7 天；按小时写，不受会话时区夏令时影响
  accepted_by uuid REFERENCES user_account(id),
  accepted_at timestamptz,
  closed_at   timestamptz,                                                                       -- 撤销或标为过期的时刻
  UNIQUE (tenant_id, id),
  CONSTRAINT member_invite_valid_7_days CHECK (expires_at > created_at AND expires_at - created_at <= interval '7 days'),
  CONSTRAINT member_invite_accepted_shape CHECK ((status = 'ACCEPTED') = (accepted_at IS NOT NULL) AND (accepted_at IS NULL) = (accepted_by IS NULL)),
  CONSTRAINT member_invite_closed_shape CHECK ((status IN ('REVOKED', 'EXPIRED')) = (closed_at IS NOT NULL))
);
-- 同一个邮箱在同一个租户里，同时只有一份待接受的邀请
CREATE UNIQUE INDEX member_invite_one_pending ON member_invite (tenant_id, email) WHERE status = 'PENDING';

COMMENT ON TABLE member_invite IS 'A2-03 成员邀请：邮箱邀请链接 7 天有效，只能接受一次；链接里的令牌只存哈希。清理依据：expires_at';
COMMENT ON COLUMN member_invite.email IS 'PII：被邀请人的邮箱（小写）';

CREATE FUNCTION trg_member_invite_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING' THEN RAISE EXCEPTION '新邀请只能是待接受状态'; END IF;
    RETURN NEW;
  END IF;
  IF ROW(NEW.tenant_id, NEW.email, NEW.role, NEW.token_hash, NEW.invited_by, NEW.created_at, NEW.expires_at)
     IS DISTINCT FROM ROW(OLD.tenant_id, OLD.email, OLD.role, OLD.token_hash, OLD.invited_by, OLD.created_at, OLD.expires_at) THEN
    RAISE EXCEPTION '邀请的内容不可改；要改就撤销后重发';
  END IF;
  IF OLD.status <> 'PENDING' THEN
    RAISE EXCEPTION '邀请已经结束（%），不能再动', OLD.status;
  END IF;
  IF NEW.status = 'ACCEPTED' THEN
    IF OLD.expires_at <= now() THEN RAISE EXCEPTION '邀请已过期'; END IF;
    IF NEW.accepted_by IS NULL THEN RAISE EXCEPTION '接受邀请要写明是谁接受的'; END IF;
    NEW.accepted_at := now();          -- 时间由数据库盖，不信应用传的
    NEW.closed_at := NULL;
  ELSIF NEW.status IN ('REVOKED', 'EXPIRED') THEN
    IF NEW.status = 'EXPIRED' AND OLD.expires_at > now() THEN RAISE EXCEPTION '邀请还没到期'; END IF;
    NEW.closed_at := now();
    NEW.accepted_at := NULL;
    NEW.accepted_by := NULL;
  ELSE
    -- 仍是待接受：接受人和时间不许先填
    IF NEW.accepted_by IS NOT NULL OR NEW.accepted_at IS NOT NULL OR NEW.closed_at IS NOT NULL THEN
      RAISE EXCEPTION '待接受的邀请不能带接受或结束信息';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER member_invite_guard BEFORE INSERT OR UPDATE ON member_invite
  FOR EACH ROW EXECUTE FUNCTION trg_member_invite_guard();

SELECT app_secure_tenant_table('member_invite', 'SELECT, INSERT, UPDATE');
-- 被邀请的人点开链接时还不属于这个租户，没有租户上下文：认证流程按令牌哈希查验，并以当前用户的身份接受
CREATE POLICY auth_lookup ON member_invite FOR SELECT TO app_auth USING (true);
CREATE POLICY auth_accept ON member_invite FOR UPDATE TO app_auth
  USING (status = 'PENDING') WITH CHECK (status = 'ACCEPTED' AND accepted_by = app_user_id());
GRANT SELECT ON member_invite TO app_auth;
GRANT UPDATE (status, accepted_by) ON member_invite TO app_auth;

-- ---------- support_access_grant：平台员工代入 ----------
CREATE TABLE support_access_grant (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  staff_user_id uuid NOT NULL REFERENCES user_account(id),                       -- 申请代入的平台员工
  reason        text NOT NULL CHECK (length(btrim(reason)) >= 4),                -- 为什么要看；商户同意前看得到
  ticket_id     uuid,                                                            -- 因哪张工单而起；经工单授权时必填
  access_mode   text NOT NULL DEFAULT 'READ_ONLY' CHECK (access_mode IN ('READ_ONLY', 'READ_WRITE')),
  status        text NOT NULL DEFAULT 'REQUESTED' CHECK (status IN ('REQUESTED', 'APPROVED', 'DENIED', 'REVOKED', 'EXPIRED')),
  consent_via   text CHECK (consent_via IN ('ADMIN_CONSOLE', 'TICKET')),         -- 商户在后台点的同意，还是在工单里授权的
  requested_at  timestamptz NOT NULL DEFAULT now(),
  decided_by    uuid REFERENCES user_account(id),                                -- 点同意或拒绝的商户成员
  decided_at    timestamptz,
  expires_at    timestamptz,                                                     -- 同意之后到什么时候为止
  ended_at      timestamptz,                                                     -- 提前撤销或到期的时刻
  ended_by      uuid REFERENCES user_account(id),
  UNIQUE (tenant_id, id),
  CONSTRAINT support_access_decision_shape CHECK (
    (decided_at IS NULL) = (decided_by IS NULL)
    AND (status NOT IN ('APPROVED', 'DENIED', 'EXPIRED') OR decided_at IS NOT NULL)
    AND (status <> 'REQUESTED' OR decided_at IS NULL)),
  CONSTRAINT support_access_approved_shape CHECK (
    (status NOT IN ('APPROVED', 'EXPIRED') OR (expires_at IS NOT NULL AND consent_via IS NOT NULL))
    AND (status NOT IN ('REQUESTED', 'DENIED') OR expires_at IS NULL)),
  CONSTRAINT support_access_max_2_hours CHECK (expires_at IS NULL OR (expires_at > decided_at AND expires_at - decided_at <= interval '2 hours')),
  CONSTRAINT support_access_ticket_consent CHECK (consent_via IS DISTINCT FROM 'TICKET' OR ticket_id IS NOT NULL),
  CONSTRAINT support_access_ended_shape CHECK ((status IN ('REVOKED', 'EXPIRED')) = (ended_at IS NOT NULL))
);
CREATE INDEX support_access_active ON support_access_grant (tenant_id, staff_user_id, expires_at) WHERE status = 'APPROVED';

COMMENT ON TABLE support_access_grant IS 'A2-08 支持人员代入：平台员工要看商户后台，先在这里申请并写明理由；只有商户成员能同意（在后台点同意，或在工单里授权）。默认只读，同意后最长 2 小时，商户可随时撤销。判断有没有代入权：status = APPROVED 且没过 expires_at';
COMMENT ON COLUMN support_access_grant.access_mode IS '默认 READ_ONLY；READ_WRITE 要在申请时写明，商户同意的就是这个范围，之后不可改';

CREATE FUNCTION trg_support_access_grant_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'REQUESTED' OR NEW.decided_by IS NOT NULL OR NEW.expires_at IS NOT NULL OR NEW.consent_via IS NOT NULL OR NEW.ended_at IS NOT NULL THEN
      RAISE EXCEPTION '代入只能从“已申请”开始，不能自带同意';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM staff_account s WHERE s.user_id = NEW.staff_user_id) THEN
      RAISE EXCEPTION '申请代入的人不是平台员工';
    END IF;
    RETURN NEW;
  END IF;

  IF ROW(NEW.tenant_id, NEW.staff_user_id, NEW.reason, NEW.access_mode, NEW.requested_at)
     IS DISTINCT FROM ROW(OLD.tenant_id, OLD.staff_user_id, OLD.reason, OLD.access_mode, OLD.requested_at) THEN
    RAISE EXCEPTION '代入申请的对象、理由和范围不可改；要改就撤回后重新申请';
  END IF;
  IF OLD.status <> 'REQUESTED' AND NEW.ticket_id IS DISTINCT FROM OLD.ticket_id THEN
    RAISE EXCEPTION '决定之后不能再改关联的工单';
  END IF;

  IF NEW.status = OLD.status THEN
    IF ROW(NEW.consent_via, NEW.decided_by, NEW.decided_at, NEW.expires_at, NEW.ended_at, NEW.ended_by)
       IS DISTINCT FROM ROW(OLD.consent_via, OLD.decided_by, OLD.decided_at, OLD.expires_at, OLD.ended_at, OLD.ended_by) THEN
      RAISE EXCEPTION '状态没变时不能改同意与结束信息';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.status = 'REQUESTED' AND NEW.status IN ('APPROVED', 'DENIED') THEN
    -- 同意与拒绝只能出自商户：必须是商户请求（app_user），而且是当前登录的那位成员本人
    IF current_user <> 'app_user' OR app_is_program_session() OR NEW.decided_by IS DISTINCT FROM app_user_id() THEN
      RAISE EXCEPTION '代入只能由商户成员本人同意或拒绝' USING ERRCODE = '42501';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM membership m
                   WHERE m.tenant_id = NEW.tenant_id AND m.user_id = NEW.decided_by AND m.status = 'ACTIVE') THEN
      RAISE EXCEPTION '同意人不是这个租户的在任成员' USING ERRCODE = '42501';
    END IF;
    NEW.decided_at := now();
    NEW.ended_at := NULL;
    NEW.ended_by := NULL;
    IF NEW.status = 'APPROVED' THEN
      IF NEW.consent_via IS NULL THEN RAISE EXCEPTION '同意时要写明是在后台点的还是在工单里授权的'; END IF;
      NEW.expires_at := coalesce(NEW.expires_at, NEW.decided_at + interval '2 hours');
      IF NEW.expires_at <= NEW.decided_at OR NEW.expires_at - NEW.decided_at > interval '2 hours' THEN
        RAISE EXCEPTION '代入最长 2 小时';
      END IF;
    ELSE
      NEW.expires_at := NULL;
    END IF;
  ELSIF OLD.status IN ('REQUESTED', 'APPROVED') AND NEW.status = 'REVOKED' THEN
    -- 平台撤回申请，或商户、平台提前结束
    NEW.ended_at := now();
  ELSIF OLD.status = 'APPROVED' AND NEW.status = 'EXPIRED' THEN
    IF OLD.expires_at > now() THEN RAISE EXCEPTION '代入还没到期'; END IF;
    NEW.ended_at := now();
  ELSE
    RAISE EXCEPTION '代入不允许从 % 变成 %', OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER support_access_grant_guard BEFORE INSERT OR UPDATE ON support_access_grant
  FOR EACH ROW EXECUTE FUNCTION trg_support_access_grant_guard();

-- 商户能看、能同意、拒绝、撤销；申请只能由平台发起
SELECT app_secure_tenant_table('support_access_grant', 'SELECT, UPDATE');

-- ---------- ownership_transfer：所有权转让与恢复 ----------
CREATE TABLE ownership_transfer (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id              uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  kind                   text NOT NULL CHECK (kind IN ('TRANSFER', 'RECOVERY')),   -- 转让（A2-04）；所有者失联后的恢复（A1-08）
  from_user_id           uuid NOT NULL REFERENCES user_account(id),               -- 现任所有者
  to_user_id             uuid NOT NULL REFERENCES user_account(id),               -- 接手的人
  ticket_id              uuid,                                                    -- 恢复走工单：核对企业验证文件的那张
  status                 text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'COOLING_OFF', 'COMPLETED', 'CANCELLED')),
  from_confirmed_at      timestamptz,                                             -- 现任所有者确认；恢复时为空（人联系不上）
  to_confirmed_at        timestamptz,                                             -- 接手的人确认
  cooling_off_started_at timestamptz,
  cooling_off_until      timestamptz,                                             -- 冷静期：转让 24 小时，恢复 72 小时
  completed_at           timestamptz,
  cancelled_at           timestamptz,
  cancelled_by           uuid REFERENCES user_account(id),
  created_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CONSTRAINT ownership_transfer_two_parties CHECK (from_user_id <> to_user_id),
  CONSTRAINT ownership_transfer_recovery_ticket CHECK (kind <> 'RECOVERY' OR ticket_id IS NOT NULL),
  CONSTRAINT ownership_transfer_confirmed_first CHECK (
    status NOT IN ('COOLING_OFF', 'COMPLETED')
    OR (to_confirmed_at IS NOT NULL AND cooling_off_started_at IS NOT NULL AND cooling_off_until IS NOT NULL
        AND (kind = 'RECOVERY' OR from_confirmed_at IS NOT NULL))),
  CONSTRAINT ownership_transfer_cooling_off_length CHECK (
    cooling_off_until IS NULL
    OR cooling_off_until - cooling_off_started_at >= CASE kind WHEN 'RECOVERY' THEN interval '72 hours' ELSE interval '24 hours' END),
  CONSTRAINT ownership_transfer_completed_shape CHECK ((status = 'COMPLETED') = (completed_at IS NOT NULL)),
  CONSTRAINT ownership_transfer_not_before_cooling_off CHECK (completed_at IS NULL OR completed_at >= cooling_off_until),
  CONSTRAINT ownership_transfer_cancelled_shape CHECK ((status = 'CANCELLED') = (cancelled_at IS NOT NULL))
);
-- 一个租户同时只有一件进行中的转让或恢复
CREATE UNIQUE INDEX ownership_transfer_one_open ON ownership_transfer (tenant_id) WHERE status IN ('PENDING', 'COOLING_OFF');

COMMENT ON TABLE ownership_transfer IS 'A2-04 所有权转让：双方确认后进入 24 小时冷静期，到点才能完成。A1-08 所有者失联时的恢复：走工单、核对企业验证文件，冷静期 72 小时（期间通知全部管理员）。完成时由应用在同一个事务里改 membership 的角色';

CREATE FUNCTION trg_ownership_transfer_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  is_platform boolean := current_user = 'app_platform';
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING' OR NEW.to_confirmed_at IS NOT NULL OR NEW.cooling_off_started_at IS NOT NULL
       OR NEW.cooling_off_until IS NOT NULL OR NEW.completed_at IS NOT NULL OR NEW.cancelled_at IS NOT NULL THEN
      RAISE EXCEPTION '转让只能从“待确认”开始';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM membership m WHERE m.tenant_id = NEW.tenant_id AND m.user_id = NEW.from_user_id AND m.role = 'OWNER') THEN
      RAISE EXCEPTION '转出方不是这个租户现任的所有者';
    END IF;
    IF NEW.kind = 'RECOVERY' THEN
      -- 恢复只能由平台在核对完文件后发起；现任所有者联系不上，没有他的确认
      IF NOT is_platform THEN RAISE EXCEPTION '所有者失联后的恢复只能由平台发起' USING ERRCODE = '42501'; END IF;
      NEW.from_confirmed_at := NULL;
    ELSE
      -- 转让由现任所有者本人发起，发起即他这一方的确认
      IF NOT is_platform AND app_user_id() IS DISTINCT FROM NEW.from_user_id THEN
        RAISE EXCEPTION '所有权转让只能由现任所有者本人发起' USING ERRCODE = '42501';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM membership m
                     WHERE m.tenant_id = NEW.tenant_id AND m.user_id = NEW.to_user_id AND m.status = 'ACTIVE') THEN
        RAISE EXCEPTION '接手的人要先是这个租户的在任成员';
      END IF;
      NEW.from_confirmed_at := now();
    END IF;
    RETURN NEW;
  END IF;

  IF ROW(NEW.tenant_id, NEW.kind, NEW.from_user_id, NEW.to_user_id, NEW.ticket_id, NEW.created_at, NEW.from_confirmed_at)
     IS DISTINCT FROM ROW(OLD.tenant_id, OLD.kind, OLD.from_user_id, OLD.to_user_id, OLD.ticket_id, OLD.created_at, OLD.from_confirmed_at) THEN
    RAISE EXCEPTION '转让的双方、类型和转出方的确认不可改；要改就取消后重新发起';
  END IF;
  IF OLD.status IN ('COMPLETED', 'CANCELLED') THEN
    RAISE EXCEPTION '转让已经结束（%），不能再动', OLD.status;
  END IF;

  -- 接手方的确认：只能由他本人（或平台，在恢复流程里）给，给了不能收回；时间由数据库盖
  IF NEW.to_confirmed_at IS DISTINCT FROM OLD.to_confirmed_at THEN
    IF OLD.to_confirmed_at IS NOT NULL THEN RAISE EXCEPTION '确认给出后不能改'; END IF;
    IF NOT is_platform AND app_user_id() IS DISTINCT FROM OLD.to_user_id THEN
      RAISE EXCEPTION '只有接手的人本人能确认' USING ERRCODE = '42501';
    END IF;
    NEW.to_confirmed_at := now();
  END IF;

  -- 冷静期与完成时间只由下面的流转来盖，应用传什么都不算
  NEW.cooling_off_started_at := OLD.cooling_off_started_at;
  NEW.cooling_off_until := OLD.cooling_off_until;
  NEW.completed_at := NULL;
  NEW.cancelled_at := NULL;

  IF NEW.status = OLD.status THEN
    NEW.cancelled_by := NULL;
    RETURN NEW;
  END IF;
  IF OLD.status = 'PENDING' AND NEW.status = 'COOLING_OFF' THEN
    IF NEW.to_confirmed_at IS NULL OR (NEW.kind = 'TRANSFER' AND NEW.from_confirmed_at IS NULL) THEN
      RAISE EXCEPTION '双方都确认之后才进入冷静期';
    END IF;
    NEW.cooling_off_started_at := now();
    NEW.cooling_off_until := now() + CASE NEW.kind WHEN 'RECOVERY' THEN interval '72 hours' ELSE interval '24 hours' END;
    NEW.cancelled_by := NULL;
  ELSIF OLD.status = 'COOLING_OFF' AND NEW.status = 'COMPLETED' THEN
    IF now() < OLD.cooling_off_until THEN
      RAISE EXCEPTION '冷静期还没结束（到 %）', OLD.cooling_off_until;
    END IF;
    NEW.completed_at := now();
    NEW.cancelled_by := NULL;
  ELSIF NEW.status = 'CANCELLED' THEN
    NEW.cancelled_at := now();
  ELSE
    RAISE EXCEPTION '转让不允许从 % 变成 %', OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ownership_transfer_guard BEFORE INSERT OR UPDATE ON ownership_transfer
  FOR EACH ROW EXECUTE FUNCTION trg_ownership_transfer_guard();

SELECT app_secure_tenant_table('ownership_transfer', 'SELECT, INSERT, UPDATE');

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('role_grant', 'TENANT', 'A2', false, false, '单独授权；只能撤销，不能改、不能删'),
  ('member_invite', 'TENANT', 'A2', false, false, '成员邀请；认证流程可按令牌哈希查验并接受'),
  ('support_access_grant', 'TENANT', 'A2', false, false, '平台员工代入：平台申请、商户同意；商户不能代平台发起'),
  ('ownership_transfer', 'TENANT', 'A2', false, false, '所有权转让与恢复的冷静期；模块卡“数据”栏没有列，为 A2-04、A1-08 补的');
UPDATE table_registry SET note = '成员：六个角色、停用状态、一个租户一个所有者（0110）。认证流程可读当前用户自己的' WHERE table_name = 'membership';
