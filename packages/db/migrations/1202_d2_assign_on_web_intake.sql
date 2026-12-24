-- D2-04: apply the workspace's saved routing rules to a website inquiry as it arrives. The public intake runs as app_public
-- and cannot read rules or assign; this trigger does (for that role only: other writers call autoAssignInquiryInDb), in the same transaction. Same ordering as autoAssignInquiryInDb;
-- The public intake writes no inquiry items, so a category rule matches the products the buyer viewed.
CREATE FUNCTION d2_assign_web_inquiry() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_mode text;
  v_rule uuid;
  v_user uuid;
BEGIN
  -- the row lock makes concurrent inquiries of one tenant take turns
  SELECT assignment_mode INTO v_mode FROM inquiry_setting WHERE tenant_id = NEW.tenant_id FOR NO KEY UPDATE;
  IF v_mode IS NULL OR v_mode = 'MANUAL' THEN
    RETURN NULL;
  END IF;
  SELECT r.id, m.user_id INTO v_rule, v_user
    FROM inquiry_assignment_rule r
    JOIN membership m ON m.tenant_id = r.tenant_id AND m.id = r.membership_id AND m.status = 'ACTIVE'
   WHERE r.tenant_id = NEW.tenant_id AND r.enabled AND m.role IN ('OWNER', 'ADMIN', 'SALES')
     AND (r.match_category_id IS NULL OR EXISTS (
           SELECT 1 FROM product p WHERE p.tenant_id = r.tenant_id AND p.id = ANY (NEW.viewed_product_ids) AND p.category_id = r.match_category_id))
     AND CASE v_mode WHEN 'ROUND_ROBIN' THEN r.match_country IS NULL
                     ELSE r.match_country IS NULL OR (r.match_country = NEW.buyer_country AND r.match_country <> 'NA')
                          -- region groups of the rules page: EU, NA (North America), XS (SEA), XM (MEA), XL (LATAM)
                          OR (r.match_country = 'EU' AND NEW.buyer_country IN ('AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE',
                              'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE'))
                          OR (r.match_country = 'NA' AND NEW.buyer_country IN ('US', 'CA', 'MX'))
                          OR (r.match_country = 'XS' AND NEW.buyer_country IN ('BN', 'KH', 'ID', 'LA', 'MY', 'MM', 'PH', 'SG', 'TH', 'TL', 'VN'))
                          OR (r.match_country = 'XM' AND NEW.buyer_country IN ('AE', 'BH', 'IL', 'IQ', 'IR', 'JO', 'KW', 'LB', 'OM', 'PS', 'QA', 'SA', 'SY', 'TR', 'YE', 'DZ', 'AO', 'BJ',
                              'BW', 'BF', 'BI', 'CV', 'CM', 'CF', 'TD', 'KM', 'CG', 'CD', 'CI', 'DJ', 'EG', 'GQ', 'ER', 'SZ', 'ET', 'GA',
                              'GM', 'GH', 'GN', 'GW', 'KE', 'LS', 'LR', 'LY', 'MG', 'MW', 'ML', 'MR', 'MU', 'MA', 'MZ', 'NA', 'NE', 'NG',
                              'RW', 'ST', 'SN', 'SC', 'SL', 'SO', 'ZA', 'SS', 'SD', 'TZ', 'TG', 'TN', 'UG', 'ZM', 'ZW'))
                          OR (r.match_country = 'XL' AND NEW.buyer_country IN ('AR', 'BO', 'BR', 'CL', 'CO', 'CR', 'CU', 'DO', 'EC', 'SV', 'GT', 'HT', 'HN', 'MX', 'NI', 'PA', 'PY', 'PE',
                              'PR', 'UY', 'VE')) END
   ORDER BY CASE WHEN v_mode = 'ROUND_ROBIN' THEN r.last_assigned_at END ASC NULLS FIRST, r.position, r.id
   LIMIT 1;
  IF v_user IS NULL THEN
    RETURN NULL;
  END IF;
  UPDATE inquiry SET assignee_id = v_user WHERE tenant_id = NEW.tenant_id AND id = NEW.id;
  IF v_mode = 'ROUND_ROBIN' THEN
    UPDATE inquiry_assignment_rule SET last_assigned_at = clock_timestamp() WHERE tenant_id = NEW.tenant_id AND id = v_rule;
  END IF;
  INSERT INTO inquiry_event (tenant_id, inquiry_id, type, actor_type, payload)
  VALUES (NEW.tenant_id, NEW.id, 'ASSIGN', 'SYSTEM', jsonb_build_object('from', NULL, 'to', v_user, 'mode', v_mode, 'ruleId', v_rule, 'source', 'intake'));
  -- app_platform must name a staff and a reason to write the audit log: the system staff, as db.asSystem does
  PERFORM set_config('app.staff_id', '00000000-0000-4000-8000-000000000000', true),
          set_config('app.access_reason', 'system:inquiry-assignment:' || NEW.id, true);
  INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
  VALUES (NEW.tenant_id, 'SYSTEM', NULL, 'inquiry.auto_assigned', 'inquiry', NEW.id, jsonb_build_object('to', v_user, 'mode', v_mode, 'ruleId', v_rule));
  PERFORM set_config('app.staff_id', '', true), set_config('app.access_reason', '', true);
  RETURN NULL;
END $$;

CREATE TRIGGER inquiry_assign_on_web_intake AFTER INSERT ON inquiry
  FOR EACH ROW WHEN (current_user = 'app_public' AND NEW.channel = 'WEB_FORM' AND NEW.status = 'NEW' AND NEW.assignee_id IS NULL AND NOT NEW.is_test)
  EXECUTE FUNCTION d2_assign_web_inquiry();

REVOKE ALL ON FUNCTION d2_assign_web_inquiry() FROM PUBLIC;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION d2_assign_web_inquiry() OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
