-- =====================================================================
-- FIX-E1-COMMENT-RLS（ADM-QUOTE 安全预审 C2）：quote_comment 的买家策略绑定报价令牌
-- 原 0610 的 buyer_insert / buyer_read 只判 tenant_id = app_tenant_id()：买家端进程只要处在某租户上下文，
-- 就能读到该租户全部报价的留言，也能给任意一张报价插留言。改为与 quote_version 相同的做法：
-- 只有凭本事务交出的令牌（app.buyer_token）能看到的那张报价（quote 的 buyer_read 策略：令牌哈希匹配，
-- 且已接受，或已发送/已查看且未过期）才能读、写它的留言。列权限不变：买家仍只能 SELECT 与按列 INSERT。
-- =====================================================================

DROP POLICY buyer_insert ON quote_comment;
DROP POLICY buyer_read ON quote_comment;

-- EXISTS 子查询以 app_public 身份执行，quote 上的 buyer_read 策略照样生效：令牌不对、报价过期、草稿都看不见
CREATE POLICY buyer_insert ON quote_comment FOR INSERT TO app_public
  WITH CHECK (tenant_id = app_tenant_id()
              AND EXISTS (SELECT 1 FROM quote q WHERE q.tenant_id = quote_comment.tenant_id AND q.id = quote_comment.quote_id));
CREATE POLICY buyer_read ON quote_comment FOR SELECT TO app_public
  USING (tenant_id = app_tenant_id()
         AND EXISTS (SELECT 1 FROM quote q WHERE q.tenant_id = quote_comment.tenant_id AND q.id = quote_comment.quote_id));
