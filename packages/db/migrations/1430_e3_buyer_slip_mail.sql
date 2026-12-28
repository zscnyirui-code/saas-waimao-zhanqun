-- E3-08 / A6-03: a slip the buyer sent was announced in the bell only. The same people now also get the e-mail their
-- notification choices allow; the hourly job (apps/admin/src/server/notification-sweep.ts) sends it, once per delivery.
GRANT CREATE ON SCHEMA public TO app_platform;
SET LOCAL ROLE app_platform;
CREATE OR REPLACE FUNCTION e3_notify_buyer_slip() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_id uuid;
BEGIN
  BEGIN
    FOR v_id IN
      INSERT INTO notification (tenant_id, user_id, channel, template_key, payload, status, dedupe_key, event_type)
      SELECT m.tenant_id, m.user_id, 'IN_APP', 'payment.slip_uploaded', jsonb_build_object('payment_request_id', NEW.payment_request_id),
             'DELIVERED', 'payment.slip_uploaded:' || NEW.id, 'payment.slip_uploaded'
        FROM membership m
       WHERE m.tenant_id = NEW.tenant_id AND m.status = 'ACTIVE'
         AND (m.role IN ('OWNER', 'FINANCE')
              OR m.user_id = (SELECT q.created_by FROM payment_request r JOIN quote q ON q.tenant_id = r.tenant_id AND q.id = r.quote_id
                               WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.payment_request_id))
      ON CONFLICT (tenant_id, user_id, dedupe_key) DO NOTHING
      RETURNING id
    LOOP
      -- its own block: a mail that cannot be queued must not take the bell notice with it
      BEGIN
        PERFORM a6_queue_mail(v_id);
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'bank slip mail not queued for claim %: %', NEW.id, SQLERRM;
      END;
    END LOOP;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'bank slip notification failed for claim %: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END $$;
RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;
