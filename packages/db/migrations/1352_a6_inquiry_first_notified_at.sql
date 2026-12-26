-- A6-06 / D1: maintain inquiry.first_notified_at from the earliest external notification_delivery
-- reaching SENT or DELIVERED for that inquiry, and backfill historical inquiries whose notifications
-- were already sent before this trigger existed.

CREATE FUNCTION a6_record_inquiry_first_notified()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_sent_at timestamptz := NEW.sent_at;
  v_inquiry_id uuid;
BEGIN
  IF v_sent_at IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT CASE
           WHEN (n.payload ->> 'inquiryId') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
             THEN (n.payload ->> 'inquiryId')::uuid
           WHEN (n.payload ->> 'inquiry_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
             THEN (n.payload ->> 'inquiry_id')::uuid
           WHEN n.dedupe_key ~ '^inquiry\.[^:]+:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(:|$)'
             THEN (substring(n.dedupe_key FROM '^inquiry\.[^:]+:([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})'))::uuid
         END
    INTO v_inquiry_id
    FROM notification n
   WHERE n.tenant_id = NEW.tenant_id
     AND n.id = NEW.notification_id;

  IF v_inquiry_id IS NULL THEN
    RETURN NULL;
  END IF;

  UPDATE inquiry i
     SET first_notified_at = LEAST(COALESCE(i.first_notified_at, v_sent_at), v_sent_at)
   WHERE i.tenant_id = NEW.tenant_id
     AND i.id = v_inquiry_id
     AND NOT i.is_test
     AND (i.first_notified_at IS NULL OR v_sent_at < i.first_notified_at);

  RETURN NULL;
END $$;

CREATE TRIGGER notification_delivery_inquiry_first_notified
  AFTER INSERT OR UPDATE OF status, sent_at ON notification_delivery
  FOR EACH ROW WHEN (NEW.status IN ('SENT', 'DELIVERED') AND NEW.sent_at IS NOT NULL)
  EXECUTE FUNCTION a6_record_inquiry_first_notified();

REVOKE ALL ON FUNCTION a6_record_inquiry_first_notified() FROM PUBLIC;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION a6_record_inquiry_first_notified() OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;

-- One-time idempotent backfill for pre-existing inquiries whose deliveries already reached SENT/DELIVERED.
SET LOCAL ROLE app_platform;
WITH inquiry_first_delivery AS (
  SELECT n.tenant_id,
         CASE
           WHEN (n.payload ->> 'inquiryId') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
             THEN (n.payload ->> 'inquiryId')::uuid
           WHEN (n.payload ->> 'inquiry_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
             THEN (n.payload ->> 'inquiry_id')::uuid
           WHEN n.dedupe_key ~ '^inquiry\.[^:]+:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(:|$)'
             THEN (substring(n.dedupe_key FROM '^inquiry\.[^:]+:([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})'))::uuid
         END AS inquiry_id,
         min(d.sent_at) AS first_sent
    FROM notification_delivery d
    JOIN notification n
      ON n.tenant_id = d.tenant_id
     AND n.id = d.notification_id
   WHERE d.status IN ('SENT', 'DELIVERED')
     AND d.sent_at IS NOT NULL
   GROUP BY 1, 2
)
UPDATE inquiry i
   SET first_notified_at = sub.first_sent
  FROM inquiry_first_delivery sub
 WHERE sub.inquiry_id IS NOT NULL
   AND i.tenant_id = sub.tenant_id
   AND i.id = sub.inquiry_id
   AND NOT i.is_test
   AND i.first_notified_at IS NULL;
RESET ROLE;
