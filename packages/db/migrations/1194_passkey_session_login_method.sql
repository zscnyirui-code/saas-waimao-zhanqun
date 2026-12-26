-- ----------------------------------------------------------------------------
-- 1194_passkey_session_login_method.sql · 会话登录方式增加通行密钥（A1-06）
-- login_event.method 早已允许 PASSKEY（0105），session.login_method 漏了这一项，用通行密钥登录时无法如实记录。
-- ----------------------------------------------------------------------------
ALTER TABLE session DROP CONSTRAINT session_login_method_check;
ALTER TABLE session ADD CONSTRAINT session_login_method_check
  CHECK (login_method IN ('EMAIL_CODE', 'PHONE_CODE', 'GOOGLE', 'APPLE', 'WECHAT', 'PASSKEY'));
