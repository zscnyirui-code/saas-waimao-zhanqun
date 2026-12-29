-- =====================================================================
-- 1441_e3_overdue_bank_transfer_stays_visible.sql
-- E3: a bank transfer request past its due date is still PENDING for the seller, but it vanished from the buyer's quote
-- page: no amount, no account, no slip upload. The buyer of that quote now sees it (marked overdue by the page) and can
-- still pay it while it is PENDING. The due date of a link or card payment (E3-03, link attributes) still closes it.
-- Cancelled requests are EXPIRED and stay hidden. It also lets the same buyer see the shipment of its order (E3-10).
-- =====================================================================
ALTER POLICY buyer_read ON payment_request
  USING (tenant_id = app_tenant_id()
         AND status IN ('PENDING', 'PROCESSING', 'SUCCEEDED', 'REFUNDED', 'DISPUTED')
         AND review_status IN ('NOT_REQUIRED', 'APPROVED')
         AND (status <> 'PENDING' OR method = 'BANK_TRANSFER' OR expires_at > now())
         AND EXISTS (SELECT 1 FROM quote q WHERE q.tenant_id = payment_request.tenant_id AND q.id = payment_request.quote_id));

-- the three buyer functions run as app_platform and repeat the policy's conditions
GRANT CREATE ON SCHEMA public TO app_platform;
SET LOCAL ROLE app_platform;
CREATE OR REPLACE FUNCTION e2_buyer_bank_accounts(p_quote uuid)
RETURNS TABLE (request_id uuid, holder_name text, bank_name text, bank_country text, swift_bic text, currency text, details_enc bytea)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT r.id, a.holder_name, a.bank_name, a.bank_country::text, a.swift_bic, a.currency::text, a.details_enc
    FROM quote q
    JOIN payment_request r ON r.tenant_id = q.tenant_id AND r.quote_id = q.id
    JOIN payout_account a ON a.tenant_id = r.tenant_id AND a.id = r.payout_account_id
   WHERE q.tenant_id = app_tenant_id() AND q.id = p_quote AND q.public_token_hash = e_buyer_token_hash()
     AND (q.status = 'ACCEPTED' OR (q.status IN ('SENT', 'VIEWED') AND q.valid_until > now()))
     AND r.method = 'BANK_TRANSFER' AND r.status IN ('PENDING', 'PROCESSING')
     AND r.review_status IN ('NOT_REQUIRED', 'APPROVED')
     AND a.status = 'ACTIVE'
$$;

CREATE OR REPLACE FUNCTION e3_buyer_slip_outcomes()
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
     AND (r.status <> 'PENDING' OR r.method = 'BANK_TRANSFER' OR r.expires_at > now())
$$;

CREATE OR REPLACE FUNCTION e3_buyer_sent_back()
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
     AND (r.status <> 'PENDING' OR r.method = 'BANK_TRANSFER' OR r.expires_at > now())
$$;

-- E3-10: the buyer of the quote sees that its order has shipped, with the carrier and the tracking number the seller
-- entered. order_lite stays unreadable for the buyer; only these three columns of this quote's own order come out.
CREATE FUNCTION e3_buyer_shipment()
RETURNS TABLE (shipped_at timestamptz, carrier text, tracking_number text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT o.shipped_at, o.carrier, o.tracking_number
    FROM quote q
    JOIN order_lite o ON o.tenant_id = q.tenant_id AND o.quote_id = q.id
   WHERE q.tenant_id = app_tenant_id()
     AND q.public_token_hash = e_buyer_token_hash()
     AND q.status = 'ACCEPTED'
     AND o.status IN ('SHIPPED', 'COMPLETED')
$$;
REVOKE ALL ON FUNCTION e3_buyer_shipment() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION e3_buyer_shipment() TO app_public;

RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;
