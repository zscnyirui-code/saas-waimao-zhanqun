-- D5 站点聊天窗：买家消息按会话落库，商户在后台读和回复。不走会话中枢，conversation / message 直接用。
-- 买家端没有表权限，只能经下面的函数动自己那一个会话：凭浏览器里的随机串（库里只存它的 sha256）。

ALTER TABLE conversation ADD COLUMN visitor_key_hash text CHECK (visitor_key_hash ~ '^[0-9a-f]{64}$');
CREATE UNIQUE INDEX conversation_by_visitor ON conversation (tenant_id, visitor_key_hash) WHERE visitor_key_hash IS NOT NULL;
COMMENT ON COLUMN conversation.visitor_key_hash IS 'D5-01 站点聊天窗访客随机串的 sha256；凭它接着同一个会话';

-- 存一条买家消息和（未被人接手时）自动回复。返回 OFF（商户没开聊天窗）、LIMIT（超过限速）、AI、HUMAN。
CREATE FUNCTION d5_chat_visitor_say(p_site uuid, p_key text, p_body text, p_reply text, p_disclosure text, p_language text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid := app_tenant_id();
  v_account uuid;
  v_conv conversation%ROWTYPE;
BEGIN
  SELECT a.id INTO v_account FROM channel_account a
   WHERE a.tenant_id = v_tenant AND a.channel = 'WEB_CHAT' AND a.status = 'ACTIVE' LIMIT 1;
  IF v_account IS NULL THEN RETURN 'OFF'; END IF;
  SELECT * INTO v_conv FROM conversation c WHERE c.tenant_id = v_tenant AND c.visitor_key_hash = p_key FOR UPDATE;
  IF NOT FOUND THEN
    -- D5-05 每个租户每小时新开会话数有上限
    IF (SELECT count(*) FROM conversation c WHERE c.tenant_id = v_tenant AND c.channel = 'WEB_CHAT'
          AND c.created_at > now() - interval '1 hour') >= 200 THEN
      RETURN 'LIMIT';
    END IF;
    INSERT INTO conversation (tenant_id, channel, channel_account_id, site_id, handled_by, language, visitor_key_hash)
    VALUES (v_tenant, 'WEB_CHAT', v_account, (SELECT s.id FROM site s WHERE s.tenant_id = v_tenant AND s.id = p_site),
            'AI', p_language, p_key)
    ON CONFLICT (tenant_id, visitor_key_hash) WHERE visitor_key_hash IS NOT NULL DO NOTHING;
    SELECT * INTO v_conv FROM conversation c WHERE c.tenant_id = v_tenant AND c.visitor_key_hash = p_key FOR UPDATE;
    INSERT INTO message (tenant_id, conversation_id, sender_type, channel, body, is_ai_disclosure, idempotency_key, sent_at)
    VALUES (v_tenant, v_conv.id, 'AI', 'WEB_CHAT', p_disclosure, true, 'chat:' || gen_random_uuid(), clock_timestamp());
  END IF;
  IF (SELECT count(*) FROM message m WHERE m.tenant_id = v_tenant AND m.conversation_id = v_conv.id
        AND m.sender_type = 'BUYER' AND m.sent_at > now() - interval '10 minutes') >= 20 THEN
    RETURN 'LIMIT';
  END IF;
  INSERT INTO message (tenant_id, conversation_id, sender_type, channel, body, idempotency_key, sent_at)
  VALUES (v_tenant, v_conv.id, 'BUYER', 'WEB_CHAT', p_body, 'chat:' || gen_random_uuid(), clock_timestamp());
  IF v_conv.handled_by = 'AI' THEN
    INSERT INTO message (tenant_id, conversation_id, sender_type, channel, body, idempotency_key, sent_at)
    VALUES (v_tenant, v_conv.id, 'AI', 'WEB_CHAT', p_reply, 'chat:' || gen_random_uuid(), clock_timestamp());
  END IF;
  UPDATE conversation SET status = 'OPEN', last_message_at = clock_timestamp() WHERE tenant_id = v_tenant AND id = v_conv.id;
  RETURN v_conv.handled_by;
END $$;

-- 访客自己那个会话的消息（开场披露由聊天窗自己显示，不重复返回）
CREATE FUNCTION d5_chat_visitor_history(p_key text)
RETURNS TABLE (id uuid, sender_type text, body text, sent_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT m.id, m.sender_type, m.body, m.sent_at FROM (
    SELECT m.id, m.sender_type, m.body, m.sent_at
      FROM conversation c JOIN message m ON m.tenant_id = c.tenant_id AND m.conversation_id = c.id
     WHERE c.tenant_id = app_tenant_id() AND c.visitor_key_hash = p_key AND NOT m.is_ai_disclosure
     ORDER BY m.sent_at DESC LIMIT 100) m
   ORDER BY m.sent_at
$$;

-- D5-02 聊天里留资生成的询盘指回这次聊天；一个会话一小时最多 3 条（留资交接不再过人机验证）
CREATE FUNCTION d5_chat_lead_allowed(p_key text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM conversation c WHERE c.tenant_id = app_tenant_id() AND c.visitor_key_hash = p_key)
     AND (SELECT count(*) FROM conversation c JOIN inquiry i ON i.tenant_id = c.tenant_id AND i.conversation_id = c.id
           WHERE c.tenant_id = app_tenant_id() AND c.visitor_key_hash = p_key AND i.created_at > now() - interval '1 hour') < 3
$$;

CREATE FUNCTION d5_chat_link_inquiry(p_key text, p_idempotency_key text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE inquiry i SET conversation_id = c.id
    FROM conversation c
   WHERE c.tenant_id = app_tenant_id() AND c.visitor_key_hash = p_key
     AND i.tenant_id = c.tenant_id AND i.channel = 'WEB_FORM' AND i.idempotency_key = p_idempotency_key AND i.conversation_id IS NULL;
  -- the lead names the visitor: the chat belongs to that contact, so export and erasure by buyer reach it
  UPDATE conversation c SET contact_id = i.contact_id
    FROM inquiry i
   WHERE c.tenant_id = app_tenant_id() AND c.visitor_key_hash = p_key AND c.contact_id IS NULL
     AND i.tenant_id = c.tenant_id AND i.conversation_id = c.id AND i.idempotency_key = p_idempotency_key AND i.contact_id IS NOT NULL
$$;

-- 商户开关：channel_account 只由平台写，这里按 site.publish 权限放行聊天窗这一种
CREATE FUNCTION d5_set_web_chat(p_enabled boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid := app_tenant_id();
  v_id uuid;
BEGIN
  IF NOT coalesce(app_member_can(v_tenant, 'site.publish', 'write'), false) THEN
    RAISE EXCEPTION '没有开关聊天窗的权限' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('d5_web_chat:' || v_tenant, 0));
  SELECT a.id INTO v_id FROM channel_account a WHERE a.tenant_id = v_tenant AND a.channel = 'WEB_CHAT' AND a.status <> 'DISCONNECTED' LIMIT 1;
  IF p_enabled AND v_id IS NULL THEN
    v_id := gen_random_uuid();
    INSERT INTO channel_account (id, tenant_id, channel, label, connected_by) VALUES (v_id, v_tenant, 'WEB_CHAT', 'Website chat', app_user_id());
    UPDATE channel_account SET hub_inbox_id = 'builtin:' || v_id, status = 'ACTIVE' WHERE tenant_id = v_tenant AND id = v_id;
  ELSIF NOT p_enabled AND v_id IS NOT NULL THEN
    UPDATE channel_account SET status = 'DISCONNECTED' WHERE tenant_id = v_tenant AND id = v_id;
  END IF;
END $$;

REVOKE ALL ON FUNCTION d5_chat_visitor_say(uuid, text, text, text, text, text), d5_chat_visitor_history(text),
  d5_chat_lead_allowed(text), d5_chat_link_inquiry(text, text), d5_set_web_chat(boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION d5_chat_visitor_say(uuid, text, text, text, text, text), d5_chat_visitor_history(text),
  d5_chat_lead_allowed(text), d5_chat_link_inquiry(text, text) TO app_public;
GRANT EXECUTE ON FUNCTION d5_set_web_chat(boolean) TO app_user;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION d5_chat_visitor_say(uuid, text, text, text, text, text) OWNER TO app_platform;
ALTER FUNCTION d5_chat_visitor_history(text) OWNER TO app_platform;
ALTER FUNCTION d5_chat_lead_allowed(text) OWNER TO app_platform;
ALTER FUNCTION d5_chat_link_inquiry(text, text) OWNER TO app_platform;
ALTER FUNCTION d5_set_web_chat(boolean) OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
