-- =====================================================================
-- 1407_e3_buyer_reads_own_slip_outcome.sql
-- E2 / E3-09: the buyer's quote page showed neither what the seller had confirmed as received nor that a slip was not
-- accepted, because app_public can only insert claims (0620, 1395). The slip table stays unreadable for the buyer. This
-- function returns only request, status, amount, source and time of the claims on the payment requests that the current
-- buyer token sees; the review note, the payer's text, the reviewer and the file columns never leave the table.
-- =====================================================================

-- The owner bypasses the buyer row policies, so the conditions of payment_request.buyer_read (0620) and quote.buyer_read
-- (0610) are written out here. No argument: tenant and quote come from the transaction's tenant and buyer token only.
CREATE FUNCTION e3_buyer_slip_outcomes()
RETURNS TABLE (payment_request_id uuid, status text, amount_minor bigint, source text, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT c.payment_request_id, c.status, c.amount_minor, c.source, c.created_at
    FROM quote q
    JOIN payment_request r ON r.tenant_id = q.tenant_id AND r.quote_id = q.id
    JOIN bank_transfer_claim c ON c.tenant_id = r.tenant_id AND c.payment_request_id = r.id
   WHERE q.tenant_id = app_tenant_id()
     AND q.public_token_hash = e_buyer_token_hash()
     AND (q.status = 'ACCEPTED' OR (q.status IN ('SENT', 'VIEWED') AND q.valid_until > now()))
     AND r.status IN ('PENDING', 'PROCESSING', 'SUCCEEDED', 'REFUNDED', 'DISPUTED')
     AND r.review_status IN ('NOT_REQUIRED', 'APPROVED')
     AND (r.status <> 'PENDING' OR r.expires_at > now())
$$;
REVOKE ALL ON FUNCTION e3_buyer_slip_outcomes() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION e3_buyer_slip_outcomes() TO app_public;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION e3_buyer_slip_outcomes() OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
