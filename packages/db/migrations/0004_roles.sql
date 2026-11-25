-- =====================================================================
-- 0004_roles.sql · 第三个行级安全角色与应用登录角色（方案 §4.5 第 3 条）
--   app_user     商户请求与工作流：只看得见 app.tenant_id 指定的租户（0002 已建）
--   app_public   买家端：只能读已发布内容、写入询盘。默认没有任何表权限，由各域的迁移逐表授予
--   app_platform 运营台：可跨租户，逐次说明理由，全程审计（0002 已建）
--   app_login    应用进程连接数据库用的唯一登录角色。不继承任何权限，
--                必须在事务里 SET LOCAL ROLE 成上面三个之一才能读写。密码不写在迁移里，由部署脚本设置
-- =====================================================================
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_public') THEN CREATE ROLE app_public NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_login')  THEN CREATE ROLE app_login LOGIN NOINHERIT; END IF;
END $$;

GRANT USAGE ON SCHEMA public TO app_public;
GRANT EXECUTE ON FUNCTION app_tenant_id(), app_user_id() TO app_public;

-- 登录角色只有“切换成这三个角色”的资格，自己什么权限也没有
GRANT app_user, app_public, app_platform TO app_login WITH INHERIT FALSE, SET TRUE;

-- 运营台上下文：谁在操作、为什么（由数据访问层在事务开头设置，审计触发器读取）
CREATE FUNCTION app_staff_id() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.staff_id', true), '')::uuid
$$;
CREATE FUNCTION app_access_reason() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.access_reason', true), '')
$$;
GRANT EXECUTE ON FUNCTION app_staff_id(), app_access_reason() TO app_user, app_public, app_platform;

-- 通用：维护 updated_at 的触发器函数，新表按需挂载
CREATE FUNCTION touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

-- 通用：只增不改的表挂这个触发器，任何角色都不能改、不能删（表所有者也不行）
CREATE FUNCTION forbid_update_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '表 % 只增不改，不允许 %', TG_TABLE_NAME, TG_OP USING ERRCODE = 'P0001';
END $$;
