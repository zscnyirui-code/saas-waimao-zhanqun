-- 0007 · @platform/core 的库内镜像（R-038、R-062、R-090）。由 packages/db/scripts/gen-core-mirror.ts 生成，不要手改。
-- 与 core 是否一致由 packages/db/tests/core-alignment.test.ts 逐项核对；core 变了就生成一份新的迁移（CREATE OR REPLACE），不改本文件。
-- 成员相关函数用 plpgsql 与 to_jsonb / to_regclass：单段测试里 membership.status（0110）、role_grant（0110）、tenant.trust_level（0130）可能还不存在，
-- 0960 换成直接引用（R-038）。全部是 SECURITY INVOKER：行级安全照常生效，看不到的行就判不通过。

-- 商户成员的六个角色（authz.ts ROLES）
CREATE FUNCTION app_roles() RETURNS text[] LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT ARRAY['OWNER', 'ADMIN', 'EDITOR', 'SALES', 'FINANCE', 'VIEWER']::text[]
$$;

-- 平台员工角色（authz.ts STAFF_ROLES）
CREATE FUNCTION app_staff_roles() RETURNS text[] LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT ARRAY['PLATFORM_ADMIN', 'OPERATIONS', 'SUPPORT', 'FINANCE_OPS', 'REVIEWER']::text[]
$$;

-- 信任等级（authz.ts TRUST_LEVELS），按从低到高排列
CREATE FUNCTION app_trust_levels() RETURNS text[] LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT ARRAY['T0', 'T1', 'T2']::text[]
$$;

-- 数据级别（data-level.ts DATA_LEVELS）
CREATE FUNCTION app_data_levels() RETURNS text[] LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT ARRAY['PUBLIC', 'INTERNAL', 'PERSONAL', 'RESTRICTED']::text[]
$$;

-- 买家站点可选语言（locale.ts SITE_LOCALES）；各段的语言校验统一调它
CREATE FUNCTION app_site_locales() RETURNS text[] LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT ARRAY['en', 'zh-CN', 'zh-TW', 'es', 'de', 'fr', 'pt', 'ar', 'ru', 'ja', 'vi', 'id', 'ms', 'th', 'ko']::text[]
$$;

-- 后台语言（locale.ts ADMIN_LOCALES）
CREATE FUNCTION app_admin_locales() RETURNS text[] LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT ARRAY['zh-CN', 'en', 'vi']::text[]
$$;

-- 权限矩阵一行：六个角色各自的 W / R / G / -（authz.ts PERMISSION_MATRIX）；不认识的权限返回 NULL
CREATE FUNCTION app_permission_marks(perm text) RETURNS jsonb LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT v.val FROM (VALUES
    ('member.manage', '{"OWNER":"W","ADMIN":"W","EDITOR":"-","SALES":"-","FINANCE":"-","VIEWER":"-"}'::jsonb),
    ('wallet.manage', '{"OWNER":"W","ADMIN":"R","EDITOR":"-","SALES":"-","FINANCE":"W","VIEWER":"-"}'::jsonb),
    ('fact.manage', '{"OWNER":"W","ADMIN":"W","EDITOR":"W","SALES":"-","FINANCE":"-","VIEWER":"R"}'::jsonb),
    ('product.manage', '{"OWNER":"W","ADMIN":"W","EDITOR":"W","SALES":"R","FINANCE":"-","VIEWER":"R"}'::jsonb),
    ('page.edit', '{"OWNER":"W","ADMIN":"W","EDITOR":"W","SALES":"-","FINANCE":"-","VIEWER":"R"}'::jsonb),
    ('site.publish', '{"OWNER":"W","ADMIN":"W","EDITOR":"G","SALES":"-","FINANCE":"-","VIEWER":"-"}'::jsonb),
    ('domain.manage', '{"OWNER":"W","ADMIN":"W","EDITOR":"-","SALES":"-","FINANCE":"-","VIEWER":"-"}'::jsonb),
    ('inquiry.view', '{"OWNER":"W","ADMIN":"W","EDITOR":"-","SALES":"W","FINANCE":"R","VIEWER":"R"}'::jsonb),
    ('inquiry.reply', '{"OWNER":"W","ADMIN":"W","EDITOR":"-","SALES":"W","FINANCE":"-","VIEWER":"-"}'::jsonb),
    ('inquiry.export', '{"OWNER":"W","ADMIN":"W","EDITOR":"-","SALES":"-","FINANCE":"-","VIEWER":"-"}'::jsonb),
    ('quote.create', '{"OWNER":"W","ADMIN":"W","EDITOR":"-","SALES":"W","FINANCE":"W","VIEWER":"-"}'::jsonb),
    ('quote.send', '{"OWNER":"W","ADMIN":"W","EDITOR":"-","SALES":"G","FINANCE":"-","VIEWER":"-"}'::jsonb),
    ('psp.manage', '{"OWNER":"W","ADMIN":"-","EDITOR":"-","SALES":"-","FINANCE":"W","VIEWER":"-"}'::jsonb),
    ('payment_request.create', '{"OWNER":"W","ADMIN":"W","EDITOR":"-","SALES":"W","FINANCE":"W","VIEWER":"-"}'::jsonb),
    ('refund.create', '{"OWNER":"W","ADMIN":"-","EDITOR":"-","SALES":"-","FINANCE":"W","VIEWER":"-"}'::jsonb),
    ('payment.reconcile', '{"OWNER":"W","ADMIN":"-","EDITOR":"-","SALES":"-","FINANCE":"W","VIEWER":"-"}'::jsonb),
    ('social.connect', '{"OWNER":"W","ADMIN":"W","EDITOR":"-","SALES":"-","FINANCE":"-","VIEWER":"-"}'::jsonb),
    ('autopilot.grant', '{"OWNER":"W","ADMIN":"W","EDITOR":"-","SALES":"-","FINANCE":"-","VIEWER":"-"}'::jsonb),
    ('content_plan.manage', '{"OWNER":"W","ADMIN":"W","EDITOR":"W","SALES":"-","FINANCE":"-","VIEWER":"-"}'::jsonb),
    ('kyb.manage', '{"OWNER":"W","ADMIN":"-","EDITOR":"-","SALES":"-","FINANCE":"-","VIEWER":"-"}'::jsonb),
    ('audit.view', '{"OWNER":"W","ADMIN":"W","EDITOR":"-","SALES":"-","FINANCE":"-","VIEWER":"-"}'::jsonb),
    ('tenant.delete_export', '{"OWNER":"W","ADMIN":"-","EDITOR":"-","SALES":"-","FINANCE":"-","VIEWER":"-"}'::jsonb)
  ) AS v(k, val) WHERE v.k = perm
$$;

-- 高风险能力要求的最低信任等级（authz.ts TRUST_REQUIREMENTS）；没登记的能力返回 NULL，调用方按拒绝处理
CREATE FUNCTION app_trust_requirement(capability text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT v.val FROM (VALUES
    ('site.publish_subdomain', 'T0'),
    ('site.indexable', 'T1'),
    ('domain.bind_custom', 'T1'),
    ('social.autopublish', 'T1'),
    ('site.certificate_badge', 'T1'),
    ('psp.connect', 'T1'),
    ('payment.collect_offline', 'T1'),
    ('payment.collect_online', 'T2')
  ) AS v(k, val) WHERE v.k = capability
$$;

-- 动作最多能调到的自主度（authz.ts ACTION_AUTONOMY 的 max）；不认识的动作返回 NULL
CREATE FUNCTION app_action_autonomy_max(action text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT v.val FROM (VALUES
    ('fact.confirm', 'L0'),
    ('site.publish', 'L1'),
    ('site.publish_fact_sync', 'L2'),
    ('social.post', 'L2'),
    ('social.post_tiktok', 'L1'),
    ('inquiry.auto_receipt', 'L2'),
    ('inquiry.reply', 'L1'),
    ('quote.send', 'L1'),
    ('refund.create', 'L0'),
    ('psp.change_payout', 'L0'),
    ('domain.change', 'L0'),
    ('article.publish', 'L2'),
    ('social.reply_comment', 'L2'),
    ('data.delete', 'L0'),
    ('data.export', 'L0')
  ) AS v(k, val) WHERE v.k = action
$$;

-- 常设授权的最长有效天数（authz.ts GRANT_MAX_DAYS，R-090）；不能签常设授权的动作返回 NULL
CREATE FUNCTION app_grant_max_days(action text) RETURNS integer LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT v.val FROM (VALUES
    ('site.publish_fact_sync', 90::integer),
    ('social.post', 90::integer),
    ('inquiry.auto_receipt', 90::integer),
    ('article.publish', 90::integer),
    ('social.reply_comment', 90::integer)
  ) AS v(k, val) WHERE v.k = action
$$;

-- 租户的信任等级是否达到 level（R-062）；看不到租户、等级未知或单段测试里还没有 trust_level 列（按 T0 计）时按规则比较，不认识的 level 一律不通过
CREATE FUNCTION app_trust_at_least(tenant uuid, level text) RETURNS boolean LANGUAGE plpgsql STABLE AS $$
DECLARE
  t jsonb;
  have integer;
  need integer;
BEGIN
  need := array_position(app_trust_levels(), level);
  IF need IS NULL THEN RETURN false; END IF;
  SELECT to_jsonb(x) INTO t FROM tenant x WHERE x.id = tenant;
  IF t IS NULL THEN RETURN false; END IF;
  have := array_position(app_trust_levels(), coalesce(t->>'trust_level', 'T0'));
  RETURN have IS NOT NULL AND have >= need;
END
$$;

-- 某人在某租户的角色：只认 ACTIVE 成员（单段测试里还没有 status 列时视为 ACTIVE）；不是成员或已停用返回 NULL
CREATE FUNCTION app_member_role(tenant uuid, usr uuid) RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE
  m jsonb;
BEGIN
  IF tenant IS NULL OR usr IS NULL THEN RETURN NULL; END IF;
  SELECT to_jsonb(x) INTO m FROM membership x WHERE x.tenant_id = tenant AND x.user_id = usr;
  IF m IS NULL OR coalesce(m->>'status', 'ACTIVE') <> 'ACTIVE' THEN RETURN NULL; END IF;
  RETURN m->>'role';
END
$$;

-- 当前会话的成员（app_user_id()）在某租户能否行使某项权限，逐格镜像 authz.ts 的 accessOf / can：
-- W 可写；R 只在 mode = read 时通过；G 要有本人 membership 上未撤销的 role_grant（有就等同 W）；- 与不认识的权限一律不通过
CREATE FUNCTION app_member_can(tenant uuid, perm text, mode text DEFAULT 'write') RETURNS boolean LANGUAGE plpgsql STABLE AS $$
DECLARE
  uid uuid := app_user_id();
  r text;
  mark text;
  granted boolean := false;
BEGIN
  IF mode IS NULL OR mode NOT IN ('read', 'write') THEN
    RAISE EXCEPTION 'app_member_can: mode 只能是 read 或 write，收到 %', mode USING ERRCODE = '22023';
  END IF;
  r := app_member_role(tenant, uid);
  IF r IS NULL THEN RETURN false; END IF;
  mark := app_permission_marks(perm)->>r;
  IF mark = 'W' THEN RETURN true; END IF;
  IF mark = 'R' THEN RETURN mode = 'read'; END IF;
  IF mark = 'G' THEN
    IF to_regclass('public.role_grant') IS NULL THEN RETURN false; END IF;
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM role_grant g JOIN membership m ON m.id = g.membership_id
                            WHERE g.tenant_id = $1 AND m.tenant_id = $1 AND m.user_id = $2
                              AND g.permission = $3 AND g.revoked_at IS NULL)'
      INTO granted USING tenant, uid, perm;
    RETURN coalesce(granted, false);
  END IF;
  RETURN false;
END
$$;

-- 程序会话（R-035 第 2 条）：app_user、没有 app.user_id、发起方是 SYSTEM 或 BUYER，且不是商户后台进程的登录身份
CREATE FUNCTION app_is_program_session() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT current_user = 'app_user'
     AND app_user_id() IS NULL
     AND coalesce(current_setting('app.initiator', true), '') IN ('SYSTEM', 'BUYER')
     AND session_user <> 'app_login_admin'
$$;

REVOKE ALL ON FUNCTION app_roles(), app_staff_roles(), app_trust_levels(), app_data_levels(), app_site_locales(), app_admin_locales(),
  app_permission_marks(text), app_trust_requirement(text), app_action_autonomy_max(text), app_grant_max_days(text),
  app_trust_at_least(uuid, text), app_member_role(uuid, uuid), app_member_can(uuid, text, text), app_is_program_session() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_roles(), app_staff_roles(), app_trust_levels(), app_data_levels(), app_site_locales(), app_admin_locales(),
  app_permission_marks(text), app_trust_requirement(text), app_action_autonomy_max(text), app_grant_max_days(text)
  TO app_user, app_public, app_platform;
GRANT EXECUTE ON FUNCTION app_trust_at_least(uuid, text), app_member_role(uuid, uuid), app_member_can(uuid, text, text), app_is_program_session()
  TO app_user, app_platform;
