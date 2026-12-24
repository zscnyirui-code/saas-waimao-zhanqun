-- =====================================================================
-- 1226_e3_buyer_reads_own_payment_link.sql
-- E2-13 / E3: a PAYMENT_LINK request had no way to reach the buyer: the URL lives in payment_link and the buyer role
-- (app_public) could read neither it nor payment_request.payment_link_id. The buyer may now read the url of an ACTIVE
-- link that is attached to a payment request the same buyer token already sees (0620 buyer_read). Column grants only.
-- =====================================================================

GRANT SELECT (payment_link_id) ON payment_request TO app_public;
GRANT SELECT (id, tenant_id, url, status) ON payment_link TO app_public;

-- The subquery on payment_request runs under the buyer's own row policy, so only the quote's visible requests count.
CREATE POLICY buyer_read ON payment_link FOR SELECT TO app_public
  USING (tenant_id = app_tenant_id()
         AND status = 'ACTIVE'
         AND EXISTS (SELECT 1 FROM payment_request r
                      WHERE r.tenant_id = payment_link.tenant_id AND r.payment_link_id = payment_link.id));

UPDATE table_registry
   SET public_read = true,
       note = '商户贴的付款链接或收款码（共用规范 §4 新增）；主机名外键指向白名单；写定后不可改。买家端凭报价令牌只读本报价收款请求所挂的在用链接（1226）'
 WHERE table_name = 'payment_link';
