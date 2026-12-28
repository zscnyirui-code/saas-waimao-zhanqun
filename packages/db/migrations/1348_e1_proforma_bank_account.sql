-- =====================================================================
-- 1348_e1_proforma_bank_account.sql
-- E1-08 / E2-05: the proforma invoice PDF names the account to pay into. The member role (app_user) cannot read
-- payout_account.details_enc (0600) and gets no column grant. This function returns only the account frozen on the one
-- quote asked for, of the current workspace, to a member who may read quotes (who downloads this document), while that
-- account is ACTIVE and the quote is still open to the buyer (as 1217: not a draft, expired, withdrawn or superseded).
-- details_enc stays ciphertext here: the admin process decrypts it.
-- =====================================================================

GRANT CREATE ON SCHEMA public TO app_platform;
SET LOCAL ROLE app_platform;

CREATE FUNCTION e1_quote_document_bank_account(p_quote uuid)
RETURNS TABLE (holder_name text, bank_name text, bank_country text, swift_bic text, currency text, details_enc bytea)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT a.holder_name, a.bank_name, a.bank_country::text, a.swift_bic, a.currency::text, a.details_enc
    FROM quote q
    JOIN payout_account a ON a.tenant_id = q.tenant_id AND a.id = q.payout_account_id
   WHERE q.tenant_id = app_tenant_id() AND q.id = p_quote AND app_member_can(app_tenant_id(), 'quote.create', 'read')
     AND (q.status = 'ACCEPTED' OR (q.status IN ('SENT', 'VIEWED') AND q.valid_until > now() AND q.public_token_hash IS NOT NULL))
     AND a.status = 'ACTIVE'
$$;

COMMENT ON FUNCTION e1_quote_document_bank_account(uuid) IS
  'E1-08: the frozen, ACTIVE account of one open quote of the current workspace for its proforma invoice; ciphertext details';

REVOKE ALL ON FUNCTION e1_quote_document_bank_account(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION e1_quote_document_bank_account(uuid) TO app_user;

RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;
