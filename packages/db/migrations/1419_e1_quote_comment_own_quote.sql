-- E1-06: a buyer writes and reads messages only on the quote its own link shows. The 0610 policies checked the
-- workspace only, so one link reached every quote's messages of that merchant. The subquery runs under the buyer_read
-- policy of quote (token hash, status, validity), the same way quote_version is limited.
ALTER POLICY buyer_insert ON quote_comment
  WITH CHECK (tenant_id = app_tenant_id()
              AND EXISTS (SELECT 1 FROM quote q WHERE q.tenant_id = quote_comment.tenant_id AND q.id = quote_comment.quote_id));
ALTER POLICY buyer_read ON quote_comment
  USING (tenant_id = app_tenant_id()
         AND EXISTS (SELECT 1 FROM quote q WHERE q.tenant_id = quote_comment.tenant_id AND q.id = quote_comment.quote_id));

-- E4-03: money the merchant sent back left the buyer's quote page saying "paid". app_public may not read bank_return
-- or refund; this function returns only the returned total (same currency; succeeded provider refunds) per payment
-- request the current buyer token sees. As in e3_buyer_slip_outcomes() (1407), the owner bypasses the buyer row
-- policies, so the conditions of payment_request.buyer_read (0620) and quote.buyer_read (0610) are written out.
CREATE FUNCTION e3_buyer_sent_back()
RETURNS TABLE (payment_request_id uuid, returned_minor bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT r.id,
         (coalesce((SELECT sum(b.amount_minor) FROM bank_return b
                     WHERE b.tenant_id = r.tenant_id AND b.payment_request_id = r.id AND b.currency = r.currency), 0)
          + coalesce((SELECT sum(f.amount_minor) FROM refund f
                       WHERE f.tenant_id = r.tenant_id AND f.payment_request_id = r.id AND f.currency = r.currency
                         AND f.status = 'SUCCEEDED'), 0))::bigint
    FROM quote q
    JOIN payment_request r ON r.tenant_id = q.tenant_id AND r.quote_id = q.id
   WHERE q.tenant_id = app_tenant_id()
     AND q.public_token_hash = e_buyer_token_hash()
     AND (q.status = 'ACCEPTED' OR (q.status IN ('SENT', 'VIEWED') AND q.valid_until > now()))
     AND r.status IN ('PENDING', 'PROCESSING', 'SUCCEEDED', 'REFUNDED', 'DISPUTED')
     AND r.review_status IN ('NOT_REQUIRED', 'APPROVED')
     AND (r.status <> 'PENDING' OR r.expires_at > now())
$$;
REVOKE ALL ON FUNCTION e3_buyer_sent_back() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION e3_buyer_sent_back() TO app_public;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION e3_buyer_sent_back() OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
