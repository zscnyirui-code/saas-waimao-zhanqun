-- ----------------------------------------------------------------------------
-- 1198_transactional_mail.sql · 工作区邀请邮件的发送记录（#128）
-- 邀请邮件发出后只记服务商返回的邮件编号与结果，日后可据此向服务商查送达凭据。
-- 不存邀请链接、令牌、标题和正文。验证码邮件没有租户，不记在这里。
-- ----------------------------------------------------------------------------
CREATE TABLE transactional_mail (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  kind                text NOT NULL CHECK (kind IN ('MEMBER_INVITE', 'MEMBER_INVITE_RESEND')),
  invitation_id       uuid NOT NULL,
  recipient           text NOT NULL CHECK (length(recipient) BETWEEN 3 AND 320),
  status              text NOT NULL CHECK (status IN ('SENT', 'FAILED')),
  provider            text NOT NULL CHECK (provider ~ '^[a-z][a-z0-9_]{1,39}$'),
  provider_message_id text CHECK (length(provider_message_id) BETWEEN 1 AND 200),
  failure_code        text CHECK (length(failure_code) BETWEEN 1 AND 100),
  sent_by             uuid NOT NULL REFERENCES user_account(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, invitation_id) REFERENCES member_invite (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT transactional_mail_outcome_shape CHECK ((status = 'FAILED') = (failure_code IS NOT NULL) AND (status = 'SENT' OR provider_message_id IS NULL))
);
CREATE INDEX transactional_mail_invitation ON transactional_mail (tenant_id, invitation_id, created_at);
COMMENT ON TABLE transactional_mail IS '邀请邮件发送记录：每次尝试一行，商户只能加和读；随邀请与租户级联删除';
COMMENT ON COLUMN transactional_mail.recipient IS 'PII：收件邮箱';
SELECT app_secure_tenant_table('transactional_mail', 'SELECT, INSERT');

INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES
  ('transactional_mail', 'TENANT', 'A2', false, false, '邀请邮件发送记录：商户只有 SELECT、INSERT；随邀请级联删除，所以不登记为只增不改');
