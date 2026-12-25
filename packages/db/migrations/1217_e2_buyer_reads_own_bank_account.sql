-- =====================================================================
-- 1217_e2_buyer_reads_own_bank_account.sql
-- E2-05 / E2-08: a BANK_TRANSFER request told the buyer a reference but never where to send the money. The buyer role
-- (app_public) still has no access to payout_account (0620). This function returns only the ACTIVE (cooling period over)
-- account of an open bank transfer request of the one quote the buyer's own token opens, under the same conditions as the
-- buyer_read policies of quote (0610) and payment_request (0620). details_enc stays ciphertext here: the storefront
-- process decrypts it.
-- =====================================================================

GRANT CREATE ON SCHEMA public TO app_platform;
SET LOCAL ROLE app_platform;

CREATE FUNCTION e2_buyer_bank_accounts(p_quote uuid)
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
     AND (r.status <> 'PENDING' OR r.expires_at > now())
     AND a.status = 'ACTIVE'
$$;

COMMENT ON FUNCTION e2_buyer_bank_accounts(uuid) IS
  'E2-08: account to pay into for each open bank transfer request of the quote the current buyer token opens; ciphertext details';

REVOKE ALL ON FUNCTION e2_buyer_bank_accounts(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION e2_buyer_bank_accounts(uuid) TO app_public;

RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;
