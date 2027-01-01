-- D5 Chatwoot connection (single tenant first, owner approved 2026-12-28): the storefront needs the per-tenant
-- Chatwoot website token at page-out time, and the merchant switch must not destroy a provisioned Chatwoot inbox.
-- The website token is a public widget identifier (it ships in the page HTML), not a secret; the admin API token
-- never lands in this database. Forward compatible: both columns are additive, old code ignores them.

ALTER TABLE channel_account ADD COLUMN chatwoot_website_token text
  CHECK (chatwoot_website_token IS NULL OR (channel = 'WEB_CHAT' AND chatwoot_website_token ~ '^[A-Za-z0-9_-]{8,200}$'));
ALTER TABLE channel_account ADD COLUMN web_chat_enabled boolean NOT NULL DEFAULT true;
COMMENT ON COLUMN channel_account.chatwoot_website_token IS 'D5 Chatwoot website widget token for this tenant inbox; public identifier shown in storefront HTML, not a credential';
COMMENT ON COLUMN channel_account.web_chat_enabled IS 'D5 merchant switch for a provisioned (Chatwoot) web chat row: false hides the widget without disconnecting the inbox';
-- One Chatwoot website inbox belongs to one tenant row, like hub_inbox_id. The format above (Chatwoot makes 24 letters and
-- digits) leaves no second spelling, such as the same token with a space, for another shop.
CREATE UNIQUE INDEX channel_account_chatwoot_token_uq ON channel_account (chatwoot_website_token)
  WHERE chatwoot_website_token IS NOT NULL;

-- The merchant console reads the switch state of its own row (token stays platform/edge only).
-- channel_account stays public_read = false; buyer edge reads its own active widget token solely via the narrow RPC below.
GRANT SELECT (web_chat_enabled) ON channel_account TO app_user;

GRANT CREATE ON SCHEMA public TO app_platform;
SET LOCAL ROLE app_platform;

CREATE OR REPLACE FUNCTION d5_chatwoot_widget_token()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT nullif(btrim(a.chatwoot_website_token), '')
    FROM channel_account a
   WHERE a.tenant_id = app_tenant_id()
     AND a.channel = 'WEB_CHAT'
     AND a.status = 'ACTIVE'
     AND a.web_chat_enabled
     AND a.chatwoot_website_token IS NOT NULL
     AND (a.hub_inbox_id IS NULL OR a.hub_inbox_id NOT LIKE 'builtin:%')
   LIMIT 1
$$;

-- The storefront hides the chat on pages already published once the merchant has switched it off. A shop that never had a
-- web chat row switched nothing off. An inbox still being connected answers nobody, so it does not count as on.
CREATE FUNCTION d5_web_chat_switched_off()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce(bool_or(a.status = 'DISCONNECTED' OR NOT a.web_chat_enabled), false)
         AND NOT coalesce(bool_or(a.status = 'ACTIVE' AND a.web_chat_enabled), false)
    FROM channel_account a
   WHERE a.tenant_id = app_tenant_id() AND a.channel = 'WEB_CHAT'
$$;

REVOKE ALL ON FUNCTION d5_chatwoot_widget_token(), d5_web_chat_switched_off() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION d5_chatwoot_widget_token(), d5_web_chat_switched_off() TO app_public;

RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;

-- Register the adopted self-hosted Chatwoot so ext_tenant_map / provision_run can reference system='chatwoot'.
-- Image digest is the one pinned in the test-server deployment (Chatwoot 4.20.1, released 2026-11-20).
SET LOCAL ROLE app_platform;
INSERT INTO oss_component (key, name, capability, kind, status, purpose, repo_url, license_spdx, license_class,
                           excluded_paths, tenant_model, decision_reason, version, version_released_at,
                           image_digest, pinned_at, stateful, max_data_level, owner, exit_plan)
VALUES ('chatwoot', 'Chatwoot', 'live chat inbox', 'SYSTEM', 'ADOPTED',
        'Self-hosted conversation hub: one Chatwoot account per tenant, website widget inbox per storefront',
        'https://github.com/chatwoot/chatwoot', 'MIT', 'PERMISSIVE', ARRAY['enterprise'],
        'One Chatwoot account per tenant; inboxes per channel; export and delete per account',
        'Owner approved single-tenant deploy and connect on 2026-12-28; MIT community edition as a separate system',
        '4.20.1', '2026-11-20T00:00:00Z',
        'sha256:49cf2b0dbbe5610417769bee15ae8a7d0474eab331ea8dbd9f3aae06d07b42cb', '2026-12-28T00:00:00Z',
        true, 'PERSONAL', 'platform', 'Disable widget injection per tenant and fall back to the builtin chat; export conversations via the Chatwoot API before retiring the account')
ON CONFLICT (key) DO NOTHING;
RESET ROLE;

-- Merchant switch, Chatwoot-aware. One press covers every live web chat row of the shop, because a shop may have the
-- builtin chat and a provisioned inbox side by side. A provisioned row (real hub inbox or website token) is never
-- disconnected: only web_chat_enabled flips. Every other row is disconnected by off, as in 1392. On brings the
-- provisioned rows back and makes a builtin row when no row of the shop is ACTIVE: an inbox that is not connected yet, or
-- has an error, answers nobody, so the merchant gets the builtin chat until it works.
GRANT CREATE ON SCHEMA public TO app_platform;
SET LOCAL ROLE app_platform;

CREATE OR REPLACE FUNCTION d5_set_web_chat(p_enabled boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid := app_tenant_id();
  v_id uuid;
BEGIN
  IF NOT coalesce(app_member_can(v_tenant, 'site.publish', 'write'), false) THEN
    RAISE EXCEPTION '没有开关聊天窗的权限' USING ERRCODE = '42501';
  END IF;
  -- neither on nor off: nothing changes, as in 1392
  IF p_enabled IS NULL THEN RETURN; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('d5_web_chat:' || v_tenant, 0));
  UPDATE channel_account a SET web_chat_enabled = p_enabled
   WHERE a.tenant_id = v_tenant AND a.channel = 'WEB_CHAT' AND a.status <> 'DISCONNECTED'
     AND (a.chatwoot_website_token IS NOT NULL OR (a.hub_inbox_id IS NOT NULL AND a.hub_inbox_id NOT LIKE 'builtin:%'));
  IF NOT p_enabled THEN
    UPDATE channel_account a SET status = 'DISCONNECTED'
     WHERE a.tenant_id = v_tenant AND a.channel = 'WEB_CHAT' AND a.status <> 'DISCONNECTED'
       AND a.chatwoot_website_token IS NULL AND (a.hub_inbox_id IS NULL OR a.hub_inbox_id LIKE 'builtin:%');
  ELSIF NOT EXISTS (SELECT 1 FROM channel_account a
                     WHERE a.tenant_id = v_tenant AND a.channel = 'WEB_CHAT' AND a.status = 'ACTIVE') THEN
    v_id := gen_random_uuid();
    INSERT INTO channel_account (id, tenant_id, channel, label, connected_by) VALUES (v_id, v_tenant, 'WEB_CHAT', 'Website chat', app_user_id());
    UPDATE channel_account SET hub_inbox_id = 'builtin:' || v_id, status = 'ACTIVE' WHERE tenant_id = v_tenant AND id = v_id;
  END IF;
END $$;

RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;

-- Builtin visitor say honours the same switch: a provisioned row switched off stores nothing either.
-- Body is 1392's with the one enabled condition added to the account lookup.
GRANT CREATE ON SCHEMA public TO app_platform;
SET LOCAL ROLE app_platform;

CREATE OR REPLACE FUNCTION d5_chat_visitor_say(p_site uuid, p_key text, p_body text, p_reply text, p_disclosure text, p_language text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid := app_tenant_id();
  v_account uuid;
  v_conv conversation%ROWTYPE;
BEGIN
  SELECT a.id INTO v_account FROM channel_account a
   WHERE a.tenant_id = v_tenant AND a.channel = 'WEB_CHAT' AND a.status = 'ACTIVE' AND a.web_chat_enabled LIMIT 1;
  IF v_account IS NULL THEN RETURN 'OFF'; END IF;
  SELECT * INTO v_conv FROM conversation c WHERE c.tenant_id = v_tenant AND c.visitor_key_hash = p_key FOR UPDATE;
  IF NOT FOUND THEN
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

RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;
