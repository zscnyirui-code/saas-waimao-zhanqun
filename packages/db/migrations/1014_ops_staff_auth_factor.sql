-- =====================================================================
-- 1014_ops_staff_auth_factor.sql · 运营员工 TOTP 因子复用 auth_factor 最小权限加固（OPS-STAFF-AUTH-FACTOR-PG）
-- 依据：DISPATCH-2026-12-15 §2-M1、0105_a1_auth.sql（A1-06 / A1-11）、I1-08（平台员工强制两步验证与最小权限）。
--
-- 说明：
--   1. 运营员工即 user_account（staff_account.user_id 外键指向 user_account.id），直接复用 0105 的 auth_factor
--      （kind = 'TOTP'，应用层 AES-256-GCM 密文存入 secret_enc），不新建重复因子表，不修改任何已应用迁移。
--   2. 0105 中 app_secure_platform_table('auth_factor') 默认给 app_platform 开了整表读写策略；按 M1 最小权限要求，
--      收回 app_platform 在 auth_factor 上的 SELECT / UPDATE / DELETE 权限并移除 platform_all 策略，
--      仅保留 INSERT（供基线种子预置），因子读取与 TOTP 核验一律走 app_auth（按 user_id = app_user_id() 隔离）。
--   3. 为 login_event 补充运营台（app = 'OPS'）按用户的局部索引，加速 15 分钟连续失败锁定窗口推导与员工最近登录查询。
-- =====================================================================

REVOKE SELECT, UPDATE, DELETE ON auth_factor FROM app_platform;
DROP POLICY IF EXISTS platform_all ON auth_factor;
DROP POLICY IF EXISTS platform_seed_insert ON auth_factor;
CREATE POLICY platform_seed_insert ON auth_factor FOR INSERT TO app_platform WITH CHECK (true);

CREATE INDEX IF NOT EXISTS login_event_ops_user_recent_idx
  ON login_event (user_id, created_at DESC)
  WHERE app = 'OPS' AND user_id IS NOT NULL;

UPDATE table_registry
   SET note = '两步验证因子与恢复码；仅认证角色 app_auth 可按 app_user_id() 读写本人因子，app_platform 禁读（1014）'
 WHERE table_name = 'auth_factor';
