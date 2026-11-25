-- =====================================================================
-- 0006_login_roles.sql · 库所有者与各类应用进程的身份
--
-- 1. 库所有者（执行迁移的角色）可以“切换成”三个行级安全角色，但不继承它们的权限。
--    这样所有者不切角色时仍被强制的行级安全挡住，数据修复、测试造数据时显式 SET ROLE app_platform。
--    PG16 起，角色是谁建的会影响建者自动得到哪些资格；这里显式写全，不依赖角色当初由谁创建。
-- 2. 每类应用进程一个登录角色，只能切到它用得到的角色。买家端进程里就算有一处 SQL 被注入，
--    也到不了 app_user 和 app_platform。
--      app_login_edge    买家站点与买家端接口   → app_public
--      app_login_admin   商户后台               → app_user
--      app_login_ops     平台运营台             → app_platform
--      app_login_worker  工作流与回调接口       → app_user、app_platform
--      app_login（0004） 本机与测试的全功能进程 → 三个都有；生产环境不给它设口令，无法登录
--    口令不写在迁移里，由部署脚本设置（发给服务器的是 SCRAM 摘要）。
-- =====================================================================
GRANT app_user, app_public, app_platform TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;

DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['app_login_edge', 'app_login_admin', 'app_login_ops', 'app_login_worker'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('CREATE ROLE %I LOGIN NOINHERIT', r);
    END IF;
  END LOOP;
END $$;

GRANT app_public TO app_login_edge WITH INHERIT FALSE, SET TRUE;
GRANT app_user TO app_login_admin WITH INHERIT FALSE, SET TRUE;
GRANT app_platform TO app_login_ops WITH INHERIT FALSE, SET TRUE;
GRANT app_user, app_platform TO app_login_worker WITH INHERIT FALSE, SET TRUE;
