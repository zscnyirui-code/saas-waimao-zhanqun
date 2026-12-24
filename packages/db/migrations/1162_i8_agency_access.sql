-- =====================================================================
-- 1162_i8_agency_access.sql · I8-01 代理商工作台与 I8-04 代理商访问须经商户授权、可随时撤销
--   * partner_agency_link（1060）的授权现在落到真实成员关系上：商户授权 → PENDING → 代理商本人（登录邮箱一致）接受
--     → 建 membership（编辑；“代运营”另给 site.publish 单独授权）。撤销时删掉这条成员关系并吊销停在该工作区的会话。
--   * agency_client_invite：代理商批量邀请客户开户；客户注册后在自己后台一键同意，同意才建授权。
--   * session.active_tenant_id：同一个人属于多个工作区时，当前打开的是哪一个。
-- 跨租户读写只经下面的 SECURITY DEFINER 函数，按当前登录用户或当前租户的 member.manage 收口。
-- =====================================================================

ALTER TABLE session ADD COLUMN active_tenant_id uuid REFERENCES tenant(id) ON DELETE SET NULL;

ALTER TABLE partner_agency_link
  ADD COLUMN granted_by     uuid REFERENCES user_account(id),
  ADD COLUMN agency_user_id uuid REFERENCES user_account(id),
  ADD COLUMN membership_id  uuid,
  ADD COLUMN accepted_at    timestamptz,
  ADD FOREIGN KEY (tenant_id, membership_id) REFERENCES membership (tenant_id, id) ON DELETE SET NULL (membership_id),
  ALTER COLUMN status SET DEFAULT 'PENDING';

-- 以前登记的授权从没给过对方任何访问权：改成待接受
SET LOCAL ROLE app_platform;
UPDATE partner_agency_link SET status = 'PENDING' WHERE status = 'ACTIVE';
RESET ROLE;

CREATE TABLE agency_client_invite (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_user_id    uuid NOT NULL REFERENCES user_account(id) ON DELETE CASCADE,
  agency_name       text NOT NULL CHECK (length(agency_name) BETWEEN 2 AND 160),
  client_email      text NOT NULL CHECK (client_email = lower(client_email) AND client_email LIKE '%_@_%'),
  company_name      text NOT NULL CHECK (length(company_name) BETWEEN 2 AND 120),
  access_scope      text NOT NULL CHECK (access_scope IN ('CONTENT_ONLY', 'OPERATE_NO_PAYOUT')),
  revenue_share_bps int NOT NULL CHECK (revenue_share_bps BETWEEN 0 AND 5000),
  status            text NOT NULL CHECK (status IN ('SENT', 'FAILED', 'APPROVED', 'DECLINED')),
  client_tenant_id  uuid REFERENCES tenant(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (agency_user_id, client_email)
);
COMMENT ON TABLE agency_client_invite IS 'I8-01 代理商批量邀请客户开户；跨租户（邀请时客户还没有工作区），应用角色只经 a2_agency_* 函数读写';
COMMENT ON COLUMN agency_client_invite.client_email IS 'PII：客户所有者邮箱';
SELECT app_secure_platform_table('agency_client_invite');
INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('agency_client_invite', 'PLATFORM', 'I8', false, false, '代理商批量邀请客户开户；只经 SECURITY DEFINER 函数读写');

-- 内部：把一条授权落成成员关系。已经是成员的人不改他的角色（拒绝接受）
CREATE FUNCTION a2_agency_attach(p_link uuid, p_user uuid) RETURNS void
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  l partner_agency_link%ROWTYPE;
  v_member uuid;
BEGIN
  SELECT * INTO l FROM partner_agency_link WHERE id = p_link;
  IF NOT EXISTS (SELECT 1 FROM tenant t WHERE t.id = l.tenant_id AND t.status IN ('ACTIVE', 'ONBOARDING')) THEN
    RAISE EXCEPTION 'agency_link_not_found';
  END IF;
  IF EXISTS (SELECT 1 FROM membership m WHERE m.tenant_id = l.tenant_id AND m.user_id = p_user) THEN
    RAISE EXCEPTION 'agency_already_member';
  END IF;
  INSERT INTO membership (tenant_id, user_id, role, status) VALUES (l.tenant_id, p_user, 'EDITOR', 'ACTIVE') RETURNING id INTO v_member;
  IF l.access_scope = 'OPERATE_NO_PAYOUT' THEN
    INSERT INTO role_grant (tenant_id, membership_id, permission, granted_by)
    VALUES (l.tenant_id, v_member, 'site.publish',
            coalesce(l.granted_by, (SELECT m.user_id FROM membership m WHERE m.tenant_id = l.tenant_id AND m.role = 'OWNER')));
  END IF;
  UPDATE partner_agency_link SET status = 'ACTIVE', agency_user_id = p_user, membership_id = v_member, accepted_at = now() WHERE id = p_link;
END $$;

-- ---------- 按当前登录用户（app_auth） ----------
CREATE FUNCTION a2_agency_clients()
RETURNS TABLE (link_id uuid, tenant_id uuid, company text, slug text, agency_name text, access_scope text,
               revenue_share_bps int, status text, site_status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT l.id, l.tenant_id, coalesce(t.display_name_zh, t.legal_name), t.slug, l.agency_name, l.access_scope,
         l.revenue_share_bps, l.status,
         CASE WHEN s.status = 'DRAFT' AND EXISTS (SELECT 1 FROM site_release r WHERE r.tenant_id = l.tenant_id AND r.status = 'LIVE')
              THEN 'LIVE' ELSE s.status END
    FROM user_account u
    JOIN partner_agency_link l
      ON (l.status = 'PENDING' AND lower(l.agency_contact_email) = lower(u.email))
      OR (l.status = 'ACTIVE' AND l.agency_user_id = u.id
          AND EXISTS (SELECT 1 FROM membership m WHERE m.id = l.membership_id AND m.status = 'ACTIVE'))
    JOIN tenant t ON t.id = l.tenant_id AND t.status IN ('ACTIVE', 'ONBOARDING')
    LEFT JOIN site s ON s.tenant_id = l.tenant_id
   WHERE u.id = app_user_id()
   ORDER BY l.created_at
$$;

CREATE FUNCTION a2_my_workspaces()
RETURNS TABLE (tenant_id uuid, company text, role text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT m.tenant_id, coalesce(t.display_name_zh, t.legal_name), m.role
    FROM membership m JOIN tenant t ON t.id = m.tenant_id AND t.status IN ('ACTIVE', 'ONBOARDING')
   WHERE m.user_id = app_user_id() AND m.status = 'ACTIVE'
     AND NOT EXISTS (SELECT 1 FROM partner_agency_link l WHERE l.membership_id = m.id AND l.status = 'ACTIVE')
   ORDER BY m.created_at
$$;

-- 打开另一个工作区：只能改自己的会话，且只能指向自己是在职成员的租户
CREATE FUNCTION a2_open_workspace(p_token_hash bytea, p_tenant uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE session s SET active_tenant_id = p_tenant
   WHERE s.token_hash = p_token_hash AND s.user_id = app_user_id() AND s.app = 'ADMIN' AND s.revoked_at IS NULL
     AND EXISTS (SELECT 1 FROM membership m WHERE m.user_id = app_user_id() AND m.tenant_id = p_tenant AND m.status = 'ACTIVE');
  RETURN FOUND;
END $$;

CREATE FUNCTION a2_agency_accept(p_link uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM 1 FROM partner_agency_link l JOIN user_account u ON lower(u.email) = lower(l.agency_contact_email)
    WHERE l.id = p_link AND l.status = 'PENDING' AND u.id = app_user_id() FOR UPDATE OF l;
  IF NOT FOUND THEN RAISE EXCEPTION 'agency_link_not_found'; END IF;
  PERFORM a2_agency_attach(p_link, app_user_id());
END $$;

CREATE FUNCTION a2_agency_decline(p_link uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE partner_agency_link l SET status = 'REVOKED'
    FROM user_account u
   WHERE l.id = p_link AND l.status = 'PENDING' AND u.id = app_user_id() AND lower(u.email) = lower(l.agency_contact_email);
  IF NOT FOUND THEN RAISE EXCEPTION 'agency_link_not_found'; END IF;
END $$;

-- 分润基数：授权生效之后、所给时间段内客户钱包的实际用量扣费；分润向下取整
CREATE FUNCTION a2_agency_statement(p_from timestamptz, p_to timestamptz)
RETURNS TABLE (company text, currency text, basis_micros bigint, revenue_share_bps int, share_micros bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce(t.display_name_zh, t.legal_name), c.currency, sum(c.amount_micros)::bigint, l.revenue_share_bps,
         (sum(c.amount_micros) * l.revenue_share_bps / 10000)::bigint
    FROM partner_agency_link l
    JOIN membership m ON m.id = l.membership_id AND m.status = 'ACTIVE'
    JOIN tenant t ON t.id = l.tenant_id
    JOIN usage_charge c ON c.tenant_id = l.tenant_id AND c.occurred_at >= greatest(p_from, l.accepted_at) AND c.occurred_at < p_to
   WHERE l.status = 'ACTIVE' AND l.agency_user_id = app_user_id()
   GROUP BY l.id, t.id, c.currency
   ORDER BY 1, 2
$$;

CREATE FUNCTION a2_agency_invite_save(p_email text, p_company text, p_agency text, p_scope text, p_bps int, p_status text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF app_user_id() IS NULL THEN RAISE EXCEPTION 'user context required' USING ERRCODE = '42501'; END IF;
  IF p_status NOT IN ('SENT', 'FAILED') THEN RAISE EXCEPTION 'agency_invite_status' USING ERRCODE = '22023'; END IF;
  INSERT INTO agency_client_invite (agency_user_id, agency_name, client_email, company_name, access_scope, revenue_share_bps, status)
  VALUES (app_user_id(), p_agency, lower(p_email), p_company, p_scope, p_bps, p_status)
  ON CONFLICT (agency_user_id, client_email) DO UPDATE
    SET agency_name = excluded.agency_name, company_name = excluded.company_name, access_scope = excluded.access_scope,
        revenue_share_bps = excluded.revenue_share_bps, status = excluded.status
    WHERE agency_client_invite.status <> 'APPROVED';
END $$;

CREATE FUNCTION a2_agency_invites_sent()
RETURNS TABLE (company text, client_email text, status text, signed_up boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT i.company_name, i.client_email, i.status,
         EXISTS (SELECT 1 FROM user_account u JOIN membership m ON m.user_id = u.id AND m.role = 'OWNER'
                  WHERE lower(u.email) = i.client_email)
    FROM agency_client_invite i WHERE i.agency_user_id = app_user_id() ORDER BY i.created_at DESC, i.client_email
$$;

-- ---------- 商户一侧（app_user，当前租户 + member.manage） ----------
CREATE FUNCTION a2_agency_invites_for_me()
RETURNS TABLE (id uuid, agency_name text, agency_email text, access_scope text, revenue_share_bps int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT i.id, i.agency_name, a.email, i.access_scope, i.revenue_share_bps
    FROM agency_client_invite i
    JOIN user_account u ON lower(u.email) = i.client_email AND u.id = app_user_id()
    JOIN user_account a ON a.id = i.agency_user_id
   WHERE i.status IN ('SENT', 'FAILED') AND i.agency_user_id <> app_user_id()
     AND app_member_can(app_tenant_id(), 'member.manage', 'write')
$$;

CREATE FUNCTION a2_agency_invite_decide(p_invite uuid, p_approve boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  i agency_client_invite%ROWTYPE;
  v_email text;
  v_link uuid;
BEGIN
  IF app_tenant_id() IS NULL OR NOT app_member_can(app_tenant_id(), 'member.manage', 'write') THEN
    RAISE EXCEPTION 'member.manage write permission required' USING ERRCODE = '42501';
  END IF;
  SELECT c.* INTO i FROM agency_client_invite c JOIN user_account u ON lower(u.email) = c.client_email
   WHERE c.id = p_invite AND u.id = app_user_id() AND c.status IN ('SENT', 'FAILED') FOR UPDATE OF c;
  IF NOT FOUND THEN RAISE EXCEPTION 'agency_link_not_found'; END IF;
  IF p_approve THEN
    SELECT email INTO v_email FROM user_account WHERE id = i.agency_user_id;
    -- 同一对方还挂着的授权作废，免得出现两条
    UPDATE partner_agency_link SET status = 'REVOKED'
     WHERE tenant_id = app_tenant_id() AND status = 'PENDING' AND lower(agency_contact_email) = lower(v_email);
    INSERT INTO partner_agency_link (tenant_id, agency_name, agency_contact_email, access_scope, revenue_share_bps, granted_by)
    VALUES (app_tenant_id(), i.agency_name, lower(v_email), i.access_scope, i.revenue_share_bps, app_user_id())
    RETURNING partner_agency_link.id INTO v_link;
    PERFORM a2_agency_attach(v_link, i.agency_user_id);
  END IF;
  UPDATE agency_client_invite SET status = CASE WHEN p_approve THEN 'APPROVED' ELSE 'DECLINED' END,
         client_tenant_id = app_tenant_id() WHERE agency_client_invite.id = p_invite;
END $$;

-- 撤销之后（同一事务里链接已是 REVOKED）：删掉授权带来的成员关系，吊销停在本工作区的会话
CREATE FUNCTION a2_agency_revoke(p_link uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_member uuid;
  v_user uuid;
BEGIN
  IF app_tenant_id() IS NULL OR NOT app_member_can(app_tenant_id(), 'member.manage', 'write') THEN
    RAISE EXCEPTION 'member.manage write permission required' USING ERRCODE = '42501';
  END IF;
  SELECT membership_id, agency_user_id INTO v_member, v_user FROM partner_agency_link
   WHERE id = p_link AND tenant_id = app_tenant_id() AND status = 'REVOKED';
  DELETE FROM membership WHERE id = v_member AND tenant_id = app_tenant_id() AND role <> 'OWNER';
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE session s SET revoked_at = now(), revoked_reason = 'MEMBER_REMOVED'
   WHERE s.user_id = v_user AND s.app = 'ADMIN' AND s.revoked_at IS NULL
     AND (s.active_tenant_id = app_tenant_id()
          OR NOT EXISTS (SELECT 1 FROM membership m WHERE m.user_id = v_user AND m.status = 'ACTIVE'));
END $$;

REVOKE ALL ON FUNCTION a2_agency_clients(), a2_my_workspaces(), a2_open_workspace(bytea, uuid), a2_agency_accept(uuid), a2_agency_decline(uuid),
  a2_agency_statement(timestamptz, timestamptz), a2_agency_invite_save(text, text, text, text, int, text), a2_agency_invites_sent(),
  a2_agency_invites_for_me(), a2_agency_invite_decide(uuid, boolean), a2_agency_revoke(uuid), a2_agency_attach(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION a2_agency_clients(), a2_my_workspaces(), a2_open_workspace(bytea, uuid), a2_agency_accept(uuid), a2_agency_decline(uuid),
  a2_agency_statement(timestamptz, timestamptz), a2_agency_invite_save(text, text, text, text, int, text), a2_agency_invites_sent() TO app_auth;
GRANT EXECUTE ON FUNCTION a2_agency_invites_for_me(), a2_agency_invite_decide(uuid, boolean), a2_agency_revoke(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION a2_agency_attach(uuid, uuid) TO app_platform;
GRANT EXECUTE ON FUNCTION app_user_id() TO app_platform;
DO $$
DECLARE f text;
BEGIN
  GRANT CREATE ON SCHEMA public TO app_platform;
  FOREACH f IN ARRAY ARRAY['a2_agency_clients()', 'a2_my_workspaces()', 'a2_open_workspace(bytea, uuid)', 'a2_agency_accept(uuid)', 'a2_agency_decline(uuid)',
    'a2_agency_statement(timestamptz, timestamptz)', 'a2_agency_invite_save(text, text, text, text, int, text)', 'a2_agency_invites_sent()',
    'a2_agency_invites_for_me()', 'a2_agency_invite_decide(uuid, boolean)', 'a2_agency_revoke(uuid)', 'a2_agency_attach(uuid, uuid)']
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_platform', f);
  END LOOP;
  REVOKE CREATE ON SCHEMA public FROM app_platform;
END $$;
