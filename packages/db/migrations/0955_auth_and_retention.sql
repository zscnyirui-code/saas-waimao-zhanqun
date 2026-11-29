-- =====================================================================
-- 0955_auth_and_retention.sql · 认证查找策略收紧（R-036、R-037、R-054）
--   1. app_auth 授给需要用它的登录角色（admin、ops、all；worker 与 edge 不授）；
--   2. app_auth 对四张身份表的查找策略从整表可见收紧为“只放出事务级 app.lookup_* 匹配的那一行”，
--      以及“认出是谁以后 app.user_id 对应的本人行”；
--   3. app_retention 到期清理专用通道：NOLOGIN、不授给任何登录角色，只在到期表上有带法定下限的 SELECT/DELETE；
--      app_purge_expired_login_events() 是 SECURITY DEFINER，属主 app_retention，只授 app_platform 执行。
-- =====================================================================

-- ---------- 1. 登录角色可以切到 app_auth（与 0105 的留白对应） ----------
GRANT app_auth TO app_login_admin, app_login_ops, app_login WITH INHERIT FALSE, SET TRUE;

-- ---------- 2. app_auth 的查找策略（替换 0105/0110 里“整表可见”的 auth_lookup） ----------
DROP POLICY IF EXISTS auth_lookup ON user_account;
CREATE POLICY auth_lookup ON user_account FOR SELECT TO app_auth USING (
  (email IS NOT NULL AND lower(email) = nullif(current_setting('app.lookup_email', true), ''))
  OR (phone IS NOT NULL AND phone = nullif(current_setting('app.lookup_phone', true), ''))
  OR (idp_subject IS NOT NULL AND idp_subject = nullif(current_setting('app.lookup_idp_subject', true), ''))
  OR (id = app_user_id())
);

DROP POLICY IF EXISTS auth_lookup ON session;
CREATE POLICY auth_lookup ON session FOR SELECT TO app_auth USING (
  encode(token_hash, 'hex') = nullif(current_setting('app.lookup_hash', true), '')
  OR (user_id = app_user_id())
);

DROP POLICY IF EXISTS auth_lookup ON invite_code;
CREATE POLICY auth_lookup ON invite_code FOR SELECT TO app_auth USING (
  encode(code_hash, 'hex') = nullif(current_setting('app.lookup_hash', true), '')
);

DROP POLICY IF EXISTS auth_lookup ON member_invite;
CREATE POLICY auth_lookup ON member_invite FOR SELECT TO app_auth USING (
  encode(token_hash, 'hex') = nullif(current_setting('app.lookup_hash', true), '')
);

-- ---------- 3. app_retention：到期清理专用通道（R-054、R-037） ----------
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_retention') THEN CREATE ROLE app_retention NOLOGIN; END IF;
END $$;
GRANT USAGE ON SCHEMA public TO app_retention;
GRANT app_retention TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
-- R-054：login_event 仍只增不改，只有 app_retention 能按带下限的策略删除
CREATE OR REPLACE FUNCTION forbid_update_delete_retention() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_user = 'app_retention' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION '表 % 只增不改，不允许 %', TG_TABLE_NAME, TG_OP USING ERRCODE = 'P0001';
END $$;
DROP TRIGGER IF EXISTS login_event_append_only ON login_event;
CREATE TRIGGER login_event_append_only BEFORE UPDATE OR DELETE ON login_event
  FOR EACH ROW EXECUTE FUNCTION forbid_update_delete_retention();
REVOKE ALL ON login_event FROM app_retention;
GRANT SELECT, DELETE ON login_event TO app_retention;
DROP POLICY IF EXISTS login_event_retention_select ON login_event;
CREATE POLICY login_event_retention_select ON login_event FOR SELECT TO app_retention
  USING (created_at < now() - interval '24 months');
DROP POLICY IF EXISTS login_event_retention_delete ON login_event;
CREATE POLICY login_event_retention_delete ON login_event FOR DELETE TO app_retention
  USING (created_at < now() - interval '24 months');

CREATE OR REPLACE FUNCTION app_purge_expired_login_events() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  DELETE FROM login_event WHERE created_at < now() - interval '24 months';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
-- R-037：改属主前给属主角色临时授 CREATE ON SCHEMA public，改完立即收回（PG15 起 public 模式默认不给 PUBLIC CREATE）
GRANT CREATE ON SCHEMA public TO app_retention;
ALTER FUNCTION app_purge_expired_login_events() OWNER TO app_retention;
REVOKE CREATE ON SCHEMA public FROM app_retention;
-- 属主已是 app_retention：REVOKE/GRANT 必须由属主执行（PGlite/真实库都对非属主的 GRANT 静默无效）
SET LOCAL ROLE app_retention;
REVOKE ALL ON FUNCTION app_purge_expired_login_events() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_purge_expired_login_events() TO app_platform;
RESET ROLE;

COMMENT ON ROLE app_retention IS 'R-054 到期清理定义者角色：NOLOGIN、不授给任何登录角色，只在到期表上有带法定下限的 SELECT/DELETE';
