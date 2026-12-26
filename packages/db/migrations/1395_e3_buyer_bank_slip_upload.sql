-- =====================================================================
-- 1395_e3_buyer_bank_slip_upload.sql
-- E3-09: a buyer paying by bank transfer uploads the slip itself, and the seller is told.
-- The file is kept in the database next to its claim (private: the buyer role can only insert, members read under their
-- workspace policy with the right to see payments). It is removed together with the claim and the workspace.
-- Nothing here changes a payment: the merchant reviews the claim.
-- =====================================================================
CREATE TABLE bank_transfer_slip_file (
  claim_id           uuid PRIMARY KEY,
  tenant_id          uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  payment_request_id uuid NOT NULL,
  mime_type          text NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'application/pdf')),
  content            bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 5242880),
  created_at         timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, claim_id) REFERENCES bank_transfer_claim (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX bank_transfer_slip_file_by_request ON bank_transfer_slip_file (tenant_id, payment_request_id);
COMMENT ON TABLE bank_transfer_slip_file IS 'E3-09 buyer bank slip files. PII: payer name and account. Kept and removed with bank_transfer_claim (financial records, at least 7 years)';

SELECT app_secure_tenant_table('bank_transfer_slip_file', 'SELECT');
CREATE POLICY payment_readers ON bank_transfer_slip_file AS RESTRICTIVE FOR SELECT TO app_user
  USING (app_member_can(app_tenant_id(), 'payment_request.create', 'read'));

-- The buyer role names the claim itself because it cannot read the row back.
GRANT INSERT (id) ON bank_transfer_claim TO app_public;
GRANT INSERT (claim_id, tenant_id, payment_request_id, mime_type, content) ON bank_transfer_slip_file TO app_public;
-- The subquery runs under the buyer's own row policy, so only a request this quote token sees can take a file.
CREATE POLICY buyer_upload ON bank_transfer_slip_file FOR INSERT TO app_public
  WITH CHECK (tenant_id = app_tenant_id()
              AND EXISTS (SELECT 1 FROM payment_request r
                           WHERE r.tenant_id = bank_transfer_slip_file.tenant_id AND r.id = bank_transfer_slip_file.payment_request_id
                             AND r.method = 'BANK_TRANSFER' AND r.status = 'PENDING'));

-- At most three buyer claims wait for review per payment request, whether a file came with them or only its location
-- (/_api/payments/wire-slip). The lock makes simultaneous submissions count each other.
CREATE FUNCTION trg_bank_transfer_claim_waiting_limit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  -- After the insert, so the row policy has already refused anyone whose quote token does not see the request.
  PERFORM pg_advisory_xact_lock(hashtextextended('bank_slip:' || NEW.payment_request_id::text, 0));
  IF (SELECT count(*) FROM bank_transfer_claim c
       WHERE c.tenant_id = NEW.tenant_id AND c.payment_request_id = NEW.payment_request_id AND c.source = 'BUYER' AND c.status = 'SUBMITTED') > 3 THEN
    RAISE EXCEPTION 'three slips are already waiting for review' USING ERRCODE = 'E3003';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER bank_transfer_claim_waiting_limit AFTER INSERT ON bank_transfer_claim
  FOR EACH ROW WHEN (NEW.source = 'BUYER') EXECUTE FUNCTION trg_bank_transfer_claim_waiting_limit();

-- The same file waits only once.
CREATE FUNCTION trg_bank_transfer_slip_file_limit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('bank_slip:' || NEW.payment_request_id::text, 0));
  IF NOT EXISTS (SELECT 1 FROM bank_transfer_claim c
                  WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.claim_id AND c.payment_request_id = NEW.payment_request_id
                    AND c.source = 'BUYER' AND c.status = 'SUBMITTED') THEN
    RAISE EXCEPTION 'a slip file belongs to the buyer''s own unreviewed claim' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM bank_transfer_slip_file f JOIN bank_transfer_claim c ON c.tenant_id = f.tenant_id AND c.id = f.claim_id
              WHERE f.tenant_id = NEW.tenant_id AND f.payment_request_id = NEW.payment_request_id AND c.status = 'SUBMITTED'
                AND sha256(f.content) = sha256(NEW.content)) THEN
    RAISE EXCEPTION 'this file is already waiting for review' USING ERRCODE = '23505';
  END IF;
  NEW.created_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER bank_transfer_slip_file_limit BEFORE INSERT ON bank_transfer_slip_file
  FOR EACH ROW EXECUTE FUNCTION trg_bank_transfer_slip_file_limit();

-- Owner, finance and the quote's author are told about a slip the buyer sent. A failure here never fails the upload.
CREATE FUNCTION e3_notify_buyer_slip() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  BEGIN
    INSERT INTO notification (tenant_id, user_id, channel, template_key, payload, status, dedupe_key, event_type)
    SELECT m.tenant_id, m.user_id, 'IN_APP', 'payment.slip_uploaded', jsonb_build_object('payment_request_id', NEW.payment_request_id),
           'DELIVERED', 'payment.slip_uploaded:' || NEW.id, 'payment.slip_uploaded'
      FROM membership m
     WHERE m.tenant_id = NEW.tenant_id AND m.status = 'ACTIVE'
       AND (m.role IN ('OWNER', 'FINANCE')
            OR m.user_id = (SELECT q.created_by FROM payment_request r JOIN quote q ON q.tenant_id = r.tenant_id AND q.id = r.quote_id
                             WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.payment_request_id))
    ON CONFLICT (tenant_id, user_id, dedupe_key) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'bank slip notification failed for claim %: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END $$;
CREATE TRIGGER bank_transfer_claim_notify_buyer_slip AFTER INSERT ON bank_transfer_claim
  FOR EACH ROW WHEN (NEW.source = 'BUYER') EXECUTE FUNCTION e3_notify_buyer_slip();

REVOKE ALL ON FUNCTION trg_bank_transfer_claim_waiting_limit(), trg_bank_transfer_slip_file_limit(), e3_notify_buyer_slip() FROM PUBLIC;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION trg_bank_transfer_slip_file_limit() OWNER TO app_platform;
ALTER FUNCTION trg_bank_transfer_claim_waiting_limit() OWNER TO app_platform;
ALTER FUNCTION e3_notify_buyer_slip() OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('bank_transfer_slip_file', 'TENANT', 'E3', false, true, 'E3-09 buyer bank slip files: private; the buyer role only inserts, members with the right to see payments read; removed with the claim');
