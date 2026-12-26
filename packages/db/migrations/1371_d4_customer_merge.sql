-- D4-01 customer merge, ruling R-121. A member merges a duplicate contact into the one that stays: every reference moves,
-- the duplicate is deleted and the merge is written to the audit log. Two guards are relaxed, for the platform role only:
-- activity.contact_id / company_id may move to another non-null value, and a sent quote's contact_id may too.

-- ---------- 1. activity: still no updates, except the platform re-pointing the owner columns ----------
CREATE FUNCTION trg_activity_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'app_platform'
     AND (to_jsonb(NEW) - ARRAY['contact_id', 'company_id']) = (to_jsonb(OLD) - ARRAY['contact_id', 'company_id'])
     AND (NEW.contact_id IS NOT DISTINCT FROM OLD.contact_id OR NEW.contact_id IS NOT NULL)
     AND (NEW.company_id IS NOT DISTINCT FROM OLD.company_id OR NEW.company_id IS NOT NULL) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'table activity is append-only: % is not allowed', TG_OP USING ERRCODE = 'P0001';
END $$;
DROP TRIGGER activity_no_update ON activity;
CREATE TRIGGER activity_no_update BEFORE UPDATE ON activity FOR EACH ROW EXECUTE FUNCTION trg_activity_guard();

-- ---------- 2. quote: the one condition that refused to re-point a sent quote's contact now lets the platform do it ----------
DO $do$
DECLARE
  old_line constant text := 'OR (NEW.contact_id IS DISTINCT FROM OLD.contact_id AND NEW.contact_id IS NOT NULL) THEN';
  new_line constant text := 'OR (NEW.contact_id IS DISTINCT FROM OLD.contact_id AND NEW.contact_id IS NOT NULL AND current_user <> ''app_platform'') THEN';
  def text := pg_get_functiondef('trg_quote_guard()'::regprocedure);
BEGIN
  IF (length(def) - length(replace(def, old_line, ''))) <> length(old_line) THEN
    RAISE EXCEPTION 'trg_quote_guard is not the version this migration expects';
  END IF;
  EXECUTE replace(def, old_line, new_line);
END $do$;

-- ---------- 3. the merge ----------
-- Workspace and member come from the session, never from the caller. Runs as the platform role, so every statement
-- filters by tenant_id itself.
CREATE FUNCTION d4_merge_contacts(p_survivor uuid, p_merged uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  t uuid := app_tenant_id();
  u uuid := app_user_id();
  own_only boolean;
  keep contact%ROWTYPE;
  gone contact%ROWTYPE;
  tag text;
  merged_tags text[];
  not_kept text;
  n_inquiry int;
  n_conversation int;
  n_deal int;
  n_task int;
  n_activity int;
  n_quote int;
BEGIN
  SELECT (m.role = 'SALES' AND w.sales_sees_own_inquiries_only) INTO own_only
    FROM membership m JOIN tenant w ON w.id = m.tenant_id
   WHERE m.tenant_id = t AND m.user_id = u AND m.status = 'ACTIVE' AND w.status IN ('ONBOARDING', 'ACTIVE');
  IF NOT FOUND OR NOT app_member_can(t, 'inquiry.reply', 'write') OR NOT app_member_can(t, 'quote.create', 'write') THEN
    RETURN jsonb_build_object('outcome', 'forbidden');
  END IF;
  IF p_survivor IS NULL OR p_merged IS NULL OR p_survivor = p_merged THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;

  -- fixed lock order, so two opposite merges cannot deadlock
  PERFORM 1 FROM contact c WHERE c.tenant_id = t AND c.id IN (p_survivor, p_merged) ORDER BY c.id FOR UPDATE;
  -- a member who only sees their own customers may only merge two of those
  IF own_only AND EXISTS (
       SELECT 1 FROM contact c
        WHERE c.tenant_id = t AND c.id IN (p_survivor, p_merged)
          AND c.created_by IS DISTINCT FROM u
          AND NOT EXISTS (SELECT 1 FROM inquiry i WHERE i.tenant_id = t AND i.contact_id = c.id AND i.assignee_id = u)
          AND (SELECT a.metadata->>'toMemberId' FROM audit_log a
                WHERE a.tenant_id = t AND a.action = 'contact.handoff' AND a.target_id = c.id
                ORDER BY a.created_at DESC, a.id DESC LIMIT 1) IS DISTINCT FROM u::text) THEN
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT * INTO keep FROM contact c WHERE c.tenant_id = t AND c.id = p_survivor;
  IF keep.id IS NULL THEN
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;
  SELECT * INTO gone FROM contact c WHERE c.tenant_id = t AND c.id = p_merged;
  IF gone.id IS NULL THEN
    IF EXISTS (SELECT 1 FROM audit_log a
                WHERE a.tenant_id = t AND a.action = 'contact.merge' AND a.target_id = p_survivor
                  AND a.metadata->>'mergedContactId' = p_merged::text) THEN
      RETURN jsonb_build_object('outcome', 'already_merged');
    END IF;
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;

  -- an open export or erasure request names one record; settle it before the records are combined
  IF EXISTS (SELECT 1 FROM ticket k
              WHERE k.tenant_id = t AND k.category = 'DATA_SUBJECT_REQUEST' AND k.status NOT IN ('RESOLVED', 'CLOSED')
                AND k.context->>'privacyContactId' IN (p_survivor::text, p_merged::text))
     -- requests the buyer filed on the storefront name an address, not a record
     OR EXISTS (SELECT 1 FROM data_subject_request d
                 WHERE d.tenant_id = t AND d.subject_kind = 'BUYER' AND d.status NOT IN ('COMPLETED', 'REJECTED')
                   AND lower(d.requester_email) IN (lower(keep.email), lower(gone.email))) THEN
    RETURN jsonb_build_object('outcome', 'privacy_pending');
  END IF;

  -- both records' tags survive; a second category or level stays as a plain tag
  merged_tags := keep.tags;
  FOREACH tag IN ARRAY gone.tags LOOP
    IF tag ~ '^(category|level):' AND EXISTS (SELECT 1 FROM unnest(merged_tags) x WHERE split_part(x, ':', 1) = split_part(tag, ':', 1) AND x <> tag) THEN
      tag := substr(tag, strpos(tag, ':') + 1);
    END IF;
    IF tag <> '' AND NOT tag = ANY (merged_tags) THEN
      merged_tags := merged_tags || tag;
    END IF;
  END LOOP;
  IF cardinality(merged_tags) > 30 OR length(array_to_string(merged_tags, ',')) > 1200 THEN
    RETURN jsonb_build_object('outcome', 'too_many_tags');
  END IF;

  UPDATE inquiry SET contact_id = p_survivor WHERE tenant_id = t AND contact_id = p_merged;
  GET DIAGNOSTICS n_inquiry = ROW_COUNT;
  UPDATE conversation SET contact_id = p_survivor WHERE tenant_id = t AND contact_id = p_merged;
  GET DIAGNOSTICS n_conversation = ROW_COUNT;
  UPDATE deal SET contact_id = p_survivor WHERE tenant_id = t AND contact_id = p_merged;
  GET DIAGNOSTICS n_deal = ROW_COUNT;
  UPDATE task SET contact_id = p_survivor WHERE tenant_id = t AND contact_id = p_merged;
  GET DIAGNOSTICS n_task = ROW_COUNT;
  UPDATE activity SET contact_id = p_survivor WHERE tenant_id = t AND contact_id = p_merged;
  GET DIAGNOSTICS n_activity = ROW_COUNT;
  UPDATE quote SET contact_id = p_survivor WHERE tenant_id = t AND contact_id = p_merged;
  GET DIAGNOSTICS n_quote = ROW_COUNT;

  -- a buyer who refused mail on either record stays refused on both addresses; a hard bounce is about one address only
  INSERT INTO suppression_list (tenant_id, email, reason, note, created_by)
  SELECT t, a.address, r.reason, 'customer merge', u
    FROM unnest(ARRAY[keep.email, gone.email]) AS a(address)
   CROSS JOIN LATERAL (
     SELECT x.reason FROM suppression_list x
      WHERE x.tenant_id = t AND x.email IN (keep.email, gone.email) AND x.reason <> 'HARD_BOUNCE'
      ORDER BY (x.reason = 'MANUAL'), x.created_at, x.email LIMIT 1) r
   WHERE a.address IS NOT NULL
  ON CONFLICT (tenant_id, email) DO NOTHING;

  -- values the surviving record does not take over are written down on its timeline
  not_kept := concat_ws(E'\n',
    'Name / 姓名: ' || CASE WHEN gone.name <> keep.name THEN gone.name END,
    'Email / 邮箱: ' || CASE WHEN gone.email <> keep.email THEN gone.email END,
    'Phone / 电话: ' || CASE WHEN gone.phone <> keep.phone THEN gone.phone END,
    'Country / 国家: ' || CASE WHEN gone.country <> keep.country THEN gone.country END,
    'Company / 公司: ' || CASE WHEN gone.company_id <> keep.company_id THEN
      (SELECT o.name FROM company o WHERE o.tenant_id = t AND o.id = gone.company_id) END,
    'Job title / 职位: ' || CASE WHEN gone.job_title <> keep.job_title THEN gone.job_title END,
    'Language / 语言: ' || CASE WHEN gone.language <> keep.language THEN gone.language END,
    'Time zone / 时区: ' || CASE WHEN gone.time_zone <> keep.time_zone THEN gone.time_zone END,
    'Data source / 数据来源: ' || CASE WHEN gone.data_source <> keep.data_source THEN gone.data_source END,
    'Source / 录入方式: ' || CASE WHEN gone.source <> keep.source THEN gone.source END);
  IF not_kept <> '' THEN
    -- the first line carries no contact details: read-only members see only that line
    INSERT INTO activity (tenant_id, kind, contact_id, note, actor_type, actor_id)
    VALUES (t, 'NOTE', p_survivor, 'Merged customer record / 已合并客户记录 ' || left(p_merged::text, 8) || E'\n' || not_kept, 'USER', u);
  END IF;

  -- delete first: the address is unique in the workspace and may move to the surviving record
  DELETE FROM contact WHERE tenant_id = t AND id = p_merged;
  UPDATE contact
     SET name = coalesce(keep.name, gone.name),
         email = coalesce(keep.email, gone.email),
         phone = coalesce(keep.phone, gone.phone),
         country = coalesce(keep.country, gone.country),
         language = coalesce(keep.language, gone.language),
         time_zone = coalesce(keep.time_zone, gone.time_zone),
         company_id = coalesce(keep.company_id, gone.company_id),
         job_title = coalesce(keep.job_title, gone.job_title),
         data_source = coalesce(keep.data_source, gone.data_source),
         tags = merged_tags,
         pii_purge_after = greatest(keep.pii_purge_after, gone.pii_purge_after)
   WHERE tenant_id = t AND id = p_survivor;

  -- the audit guard asks a platform-role write for a staff account and a reason; same pattern as 1202
  PERFORM set_config('app.staff_id', '00000000-0000-4000-8000-000000000000', true),
          set_config('app.access_reason', 'system:contact-merge:' || p_survivor, true);
  INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
  VALUES (t, 'USER', u, 'contact.merge', 'contact', p_survivor,
          jsonb_build_object('mergedContactId', p_merged, 'inquiries', n_inquiry, 'conversations', n_conversation,
                             'deals', n_deal, 'tasks', n_task, 'activities', n_activity, 'quotes', n_quote));
  PERFORM set_config('app.staff_id', '', true), set_config('app.access_reason', '', true);
  RETURN jsonb_build_object('outcome', 'merged', 'inquiries', n_inquiry, 'quotes', n_quote, 'activities', n_activity);
END $$;

-- ---------- 4. web intake: a merge may delete the record found by address before the inquiry is linked to it ----------
-- Same as 1206, but the record is locked before linking: the lock waits for a merge, and a record deleted meanwhile is
-- looked up again (the address has moved to the surviving record, or gets a new one). The buyer's inquiry is never lost.
GRANT CREATE ON SCHEMA public TO app_platform;
SET LOCAL ROLE app_platform;
CREATE OR REPLACE FUNCTION d4_contact_on_web_inquiry() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  found_id uuid;
BEGIN
  LOOP
    INSERT INTO contact (tenant_id, name, email, country, source)
    VALUES (NEW.tenant_id, nullif(btrim(NEW.buyer_name), ''), lower(NEW.buyer_email), NEW.buyer_country, 'INQUIRY')
    ON CONFLICT (tenant_id, email) DO NOTHING;
    SELECT c.id INTO found_id FROM contact c WHERE c.tenant_id = NEW.tenant_id AND c.email = lower(NEW.buyer_email) FOR KEY SHARE;
    EXIT WHEN found_id IS NOT NULL;
  END LOOP;
  UPDATE inquiry SET contact_id = found_id WHERE tenant_id = NEW.tenant_id AND id = NEW.id;
  RETURN NULL;
END $$;
RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;

REVOKE ALL ON FUNCTION d4_merge_contacts(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION d4_merge_contacts(uuid, uuid) TO app_user;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION d4_merge_contacts(uuid, uuid) OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
