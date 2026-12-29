-- =====================================================================
-- 1447_e1_payout_account_after_acceptance.sql
-- E1-08: a quote sent before any bank account was active could never be paid by transfer: the account is attached when
-- the quote is sent and a sent quote is frozen. Ruling 2026-12-29: an ACCEPTED quote with no account may get one, once,
-- and nothing else changes with it. The account must be an ACTIVE one of the same workspace and currency, the writer a
-- member who may create payment requests. quote_version stays as the buyer accepted it; the database itself records the
-- addition in audit_log (no account number). Never back to NULL and never replaced: the frozen-content check still holds.
-- =====================================================================
DO $do$
DECLARE
  old constant text := '  IF OLD.status <> ''DRAFT'' THEN
    NEW.total_minor := OLD.total_minor;';
  attach constant text := '  IF OLD.status = ''ACCEPTED'' AND OLD.payout_account_id IS NULL AND NEW.payout_account_id IS NOT NULL THEN
    PERFORM e_require_member(NEW.tenant_id, app_user_id(), ARRAY[''payment_request.create''], ''给已接受的报价补挂收款账户'');
    IF (to_jsonb(NEW) - ARRAY[''payout_account_id'', ''updated_at'', ''number''])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY[''payout_account_id'', ''updated_at'', ''number'']) THEN
      RAISE EXCEPTION ''补挂收款账户时不能同时改报价的其他内容（E1-08）'';
    END IF;
    -- locked until commit, so it cannot be retired between this check and the write; schema-qualified against temp tables
    PERFORM 1 FROM public.payout_account p WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.payout_account_id
       AND p.status = ''ACTIVE'' AND p.currency = NEW.currency FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION ''只能补挂本工作区、同币种、已启用的收款账户（E1-08）'';
    END IF;
    frozen_skip := frozen_skip || ''payout_account_id''::text;
    INSERT INTO public.audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
    VALUES (NEW.tenant_id, ''USER'', app_user_id(), ''quote.payout_account_added'', ''QUOTE'', NEW.id,
            jsonb_build_object(''payoutAccountId'', NEW.payout_account_id));
  END IF;

';
  def text := pg_get_functiondef('trg_quote_guard()'::regprocedure);
BEGIN
  IF position('quote.payout_account_added' IN def) > 0 THEN
    RETURN;
  END IF;
  IF (length(def) - length(replace(def, old, ''))) <> length(old) THEN
    RAISE EXCEPTION 'trg_quote_guard is not the version this migration expects';
  END IF;
  EXECUTE replace(def, old, attach || old);
END $do$;
