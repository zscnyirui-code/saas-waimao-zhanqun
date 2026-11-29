-- =====================================================================
-- 0950_cross_domain_fks.sql · 跨域组合外键（FRZ-04 整合清单 ②、R-051、R-094、R-123、R-066、R-053）
--   各域迁移只建列、不建跨段外键；这里统一补上，保证各段能单独测试。
-- =====================================================================

-- 会话 → 渠道账户（D5 → A/D5 的 channel_account）：三列外键，网站表单的会话不挂渠道账户
ALTER TABLE conversation ADD CONSTRAINT conversation_channel_account_fkey
  FOREIGN KEY (tenant_id, channel_account_id, channel) REFERENCES channel_account (tenant_id, id, channel);

-- 租户与开通向导的行业包版本 → pack_version (pack_code, version)（A → B，R-094）
ALTER TABLE tenant ADD CONSTRAINT tenant_pack_version_fkey
  FOREIGN KEY (industry_pack, industry_pack_version) REFERENCES pack_version (pack_code, version);
ALTER TABLE onboarding_session ADD CONSTRAINT onboarding_session_pack_version_fkey
  FOREIGN KEY (industry_pack, industry_pack_version) REFERENCES pack_version (pack_code, version);

-- 收款请求 → 报价（E 段内跨文件，R-123）：三列外键钉住租户、报价与收款账户
ALTER TABLE payment_request ADD CONSTRAINT payment_request_quote_payout_fkey
  FOREIGN KEY (tenant_id, quote_id, payout_account_id) REFERENCES quote (tenant_id, id, payout_account_id);

-- 法务接受记录 → 法务文档版本（基线 → A1，R-066）
ALTER TABLE legal_acceptance ADD CONSTRAINT legal_acceptance_doc_version_fkey
  FOREIGN KEY (doc_type, doc_version) REFERENCES legal_document_version (doc_type, version);


-- ---------- R-053：财务、审计与合规凭证不随租户级联删除 ----------
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT con.conname, con.conrelid::regclass::text AS tbl
      FROM pg_constraint con
     WHERE con.contype = 'f' AND con.confrelid = 'tenant'::regclass
       AND con.conrelid IN ('breach_notification'::regclass, 'data_subject_request'::regclass,
                            'official_request'::regclass, 'abuse_report'::regclass)
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tbl, r.conname);
    EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I FOREIGN KEY (tenant_id) REFERENCES tenant(id)', r.tbl, r.conname);
  END LOOP;
END $$;

-- ---------- 0945 断言要求的跨域组合外键（H/A/B/C/D/F/I 段之间） ----------
ALTER TABLE feedback ADD CONSTRAINT feedback_model_call_fkey
  FOREIGN KEY (tenant_id, model_call_id) REFERENCES model_call (tenant_id, id);
ALTER TABLE notification_action ADD CONSTRAINT notification_action_post_fkey
  FOREIGN KEY (tenant_id, post_id) REFERENCES social_post (tenant_id, id);
ALTER TABLE quote ADD CONSTRAINT quote_inquiry_fkey
  FOREIGN KEY (tenant_id, inquiry_id) REFERENCES inquiry (tenant_id, id);
ALTER TABLE quote ADD CONSTRAINT quote_contact_fkey
  FOREIGN KEY (tenant_id, contact_id) REFERENCES contact (tenant_id, id);
ALTER TABLE social_post ADD CONSTRAINT social_post_autopilot_grant_fkey
  FOREIGN KEY (tenant_id, autopilot_grant_id) REFERENCES autopilot_grant (tenant_id, id);
ALTER TABLE ops_queue_item ADD CONSTRAINT ops_queue_item_kyb_case_fkey
  FOREIGN KEY (tenant_id, kyb_case_id) REFERENCES kyb_case (tenant_id, id);
ALTER TABLE ops_queue_item ADD CONSTRAINT ops_queue_item_ticket_fkey
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES ticket (tenant_id, id);
