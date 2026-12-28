-- B2-05, B2-09: a staff member's check holds only for the certificate as it was checked. Changing what was checked, or
-- deleting the record, puts its evidence back to waiting. Merchants still cannot write the check columns themselves.
GRANT CREATE ON SCHEMA public TO app_platform;
SET LOCAL ROLE app_platform;

CREATE FUNCTION b2_certificate_recheck() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE fact_evidence SET check_status = 'PENDING', check_result = NULL, checked_at = NULL
   WHERE tenant_id = OLD.tenant_id AND certificate_id = OLD.id AND check_status <> 'PENDING';
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;

-- a candidate fact whose key or value changes is no longer what was checked
CREATE FUNCTION b2_fact_recheck() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE fact_evidence SET check_status = 'PENDING', check_result = NULL, checked_at = NULL
   WHERE tenant_id = OLD.tenant_id AND fact_id = OLD.id AND check_status <> 'PENDING';
  RETURN NEW;
END $$;

-- A member about to correct a record takes its check back first: the change then reaches no passed check, so
-- certificate_expiry_propagate (0340) does not shorten a confirmed fact, which could never be lengthened again. It only
-- ever lowers a check, in the caller's own workspace.
CREATE FUNCTION b2_withdraw_certificate_check(p_certificate uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE fact_evidence SET check_status = 'PENDING', check_result = NULL, checked_at = NULL
   WHERE tenant_id = app_tenant_id() AND certificate_id = p_certificate AND check_status <> 'PENDING'
     AND app_member_can(app_tenant_id(), 'fact.manage', 'write')
$$;

REVOKE ALL ON FUNCTION b2_certificate_recheck(), b2_fact_recheck(), b2_withdraw_certificate_check(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION b2_certificate_recheck(), b2_fact_recheck() TO app_owner;
GRANT EXECUTE ON FUNCTION b2_withdraw_certificate_check(uuid) TO app_owner, app_user;

RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;

CREATE TRIGGER fact_recheck AFTER UPDATE ON fact FOR EACH ROW
  WHEN (OLD.status = 'DRAFT' AND (OLD.attribute_key, OLD.value) IS DISTINCT FROM (NEW.attribute_key, NEW.value))
  EXECUTE FUNCTION b2_fact_recheck();

CREATE TRIGGER certificate_recheck AFTER UPDATE ON certificate FOR EACH ROW
  WHEN ((OLD.scheme_code, OLD.cert_number, OLD.standard, OLD.issuer, OLD.applicable_models, OLD.holder_name, OLD.holder_is_self,
         OLD.claim_scope, OLD.authorization_file_id, OLD.valid_from, OLD.valid_until, OLD.source_file_id, OLD.display_asset_id)
        IS DISTINCT FROM
        (NEW.scheme_code, NEW.cert_number, NEW.standard, NEW.issuer, NEW.applicable_models, NEW.holder_name, NEW.holder_is_self,
         NEW.claim_scope, NEW.authorization_file_id, NEW.valid_from, NEW.valid_until, NEW.source_file_id, NEW.display_asset_id))
  EXECUTE FUNCTION b2_certificate_recheck();
CREATE TRIGGER certificate_recheck_on_delete BEFORE DELETE ON certificate FOR EACH ROW EXECUTE FUNCTION b2_certificate_recheck();
