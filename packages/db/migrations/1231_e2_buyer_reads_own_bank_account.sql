-- =====================================================================
-- 1231_e2_buyer_reads_own_bank_account.sql
-- E2-05 / E2-08: a BANK_TRANSFER request told the buyer a reference but never where to send the money. The buyer role
-- (app_public) may now read the ACTIVE (cooling period over) account of an unpaid bank transfer request that the same
-- quote token already sees (0620 buyer_read), and only the columns the page shows. details_enc stays ciphertext here:
-- the storefront process decrypts it. Column grants only.
-- =====================================================================

GRANT SELECT (payout_account_id) ON payment_request TO app_public;
GRANT SELECT (id, tenant_id, status, holder_name, bank_name, bank_country, swift_bic, currency, details_enc)
  ON payout_account TO app_public;

-- The subquery on payment_request runs under the buyer's own row policy, so only the quote's visible requests count.
CREATE POLICY buyer_read ON payout_account FOR SELECT TO app_public
  USING (tenant_id = app_tenant_id()
         AND status = 'ACTIVE'
         AND EXISTS (SELECT 1 FROM payment_request r
                      WHERE r.tenant_id = payout_account.tenant_id AND r.payout_account_id = payout_account.id
                        AND r.method = 'BANK_TRANSFER' AND r.status IN ('PENDING', 'PROCESSING')));

UPDATE table_registry
   SET public_read = true,
       note = '收款账户：密文加尾号加指纹；改动=新建一条替换，两步验证 + 24 小时冷静期；商户不能删，全程留痕。买家端凭报价令牌只读本报价待付银行转账请求所用的在用账户（1231）'
 WHERE table_name = 'payout_account';
