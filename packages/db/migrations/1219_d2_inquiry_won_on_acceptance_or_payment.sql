-- D2-03: inquiryMachine allows QUOTED / NEGOTIATING -> WON when the quote is accepted or the money is received. Buyer
-- acceptance runs as app_public, which may not read or write inquiries; this trigger does it in the same transaction,
-- so the buyer gets no new grant. Money received means the request reached SUCCEEDED (provider webhook, bank match or a
-- member's reconciliation); a PENDING link or a test-mode payment does not count. Earlier rows are not backfilled.
CREATE FUNCTION d2_inquiry_won() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_quote uuid;
  v_inquiry uuid;
  v_from text;
BEGIN
  IF TG_TABLE_NAME = 'quote' THEN
    v_quote := NEW.id;
  ELSE
    v_quote := NEW.quote_id;
  END IF;
  -- the row lock makes a concurrent second event re-read the status, so only one of them records the change
  SELECT i.id, i.status INTO v_inquiry, v_from
    FROM quote q
    JOIN inquiry i ON i.tenant_id = q.tenant_id AND i.id = q.inquiry_id
   WHERE q.tenant_id = NEW.tenant_id AND q.id = v_quote AND i.status IN ('QUOTED', 'NEGOTIATING')
     FOR NO KEY UPDATE OF i;
  IF v_inquiry IS NULL THEN
    RETURN NULL;
  END IF;
  UPDATE inquiry SET status = 'WON' WHERE tenant_id = NEW.tenant_id AND id = v_inquiry;
  INSERT INTO inquiry_event (tenant_id, inquiry_id, type, actor_type, payload)
  VALUES (NEW.tenant_id, v_inquiry, 'STATUS_CHANGE', 'SYSTEM', jsonb_build_object('from', v_from, 'to', 'WON',
          'reason', CASE TG_TABLE_NAME WHEN 'quote' THEN 'QUOTE_ACCEPTED' ELSE 'PAYMENT_RECEIVED' END, 'quoteId', v_quote));
  RETURN NULL;
END $$;

CREATE TRIGGER quote_accepted_wins_inquiry AFTER UPDATE OF status ON quote
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status AND NEW.status = 'ACCEPTED')
  EXECUTE FUNCTION d2_inquiry_won();

CREATE TRIGGER payment_received_wins_inquiry AFTER UPDATE OF status ON payment_request
  FOR EACH ROW WHEN (OLD.status IN ('PENDING', 'PROCESSING') AND NEW.status = 'SUCCEEDED' AND NEW.livemode IS DISTINCT FROM false)
  EXECUTE FUNCTION d2_inquiry_won();

REVOKE ALL ON FUNCTION d2_inquiry_won() FROM PUBLIC;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION d2_inquiry_won() OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
