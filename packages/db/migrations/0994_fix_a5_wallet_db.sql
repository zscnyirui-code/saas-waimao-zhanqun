-- =====================================================================
-- FIX-A5-WALLET-DB（ADM-WALLET 安全预审）：转账充值申报上限在数据库层兜底
-- 应用层（apps/admin/src/server/wallet.ts）已经校验，这里防并发和绕过应用层的写入：
--   * 转账充值申报：商户同时最多 5 笔待入账（MANUAL + PENDING）—— AFTER INSERT 触发器，
--     同一租户的申报用事务级咨询锁串行，计数在锁内做，并发插入不会超过上限。
--     只约束商户角色（app_user）；平台同事代录不受此限。
-- 用 AFTER 而不是 BEFORE：让行级安全、组合外键等原有检查先报错（错误类型不变），计数时已含本行，所以按“超过”判断。
-- 未做：“每租户同时只有一笔待处理退款申请”。0151 的原有断言脚本（tests/sql/0151_a5_wallet_ledger.sql 第 7 节）
-- 明确要求商户能一次提交多笔 REQUESTED，与应用层的“一笔”规则冲突；改断言脚本不在本任务权限内，待所有者裁定，
-- 目前仍只由应用层（申请前锁钱包行再查）保证。
-- 越南盾钱包的设置上限是否改为按美元等值，待所有者确认，本迁移不涉及。
-- =====================================================================

CREATE FUNCTION trg_topup_pending_transfer_cap() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  n integer;
BEGIN
  IF current_user <> 'app_user' OR NEW.method <> 'MANUAL' OR NEW.status <> 'PENDING' THEN
    RETURN NULL;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('topup_pending_transfer:' || NEW.tenant_id::text));
  SELECT count(*) INTO n FROM topup WHERE tenant_id = NEW.tenant_id AND method = 'MANUAL' AND status = 'PENDING';
  IF n > 5 THEN
    RAISE EXCEPTION '待入账的转账申报最多 5 笔，请等已申报的入账或撤销后再申报' USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER topup_pending_transfer_cap AFTER INSERT ON topup
  FOR EACH ROW EXECUTE FUNCTION trg_topup_pending_transfer_cap();

-- 安全复审补充：商户新建充值（含转账申报）要求钱包写权限（wallet.manage），发起人若填写只能是本人；
-- 系统发起的程序会话（如在线支付回调建单）照旧可写，买家发起的不行。否则没有钱包权限的成员可以冒名把 5 笔额度占满。
CREATE POLICY wallet_manager_insert ON topup AS RESTRICTIVE FOR INSERT TO app_user
  WITH CHECK (tenant_id = app_tenant_id()
              AND ((app_is_program_session() AND current_setting('app.initiator', true) = 'SYSTEM')
                   OR (app_member_can(app_tenant_id(), 'wallet.manage', 'write')
                       AND (created_by IS NULL OR created_by = app_user_id()))));
