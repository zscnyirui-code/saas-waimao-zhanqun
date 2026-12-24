-- D3-05: the merchant's own process delivers a queued reply. app_user cannot UPDATE outbound_message, so these two
-- functions are the only way it moves a row. A claim (provider set) lasts 2 minutes: a double click finds it taken, and a
-- row whose process died before storing the result can be sent again under the same provider idempotency key (its id).
CREATE FUNCTION d3_claim_outbound_reply(p_id uuid, p_provider text) RETURNS SETOF outbound_message
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE outbound_message o SET provider = p_provider
   WHERE o.tenant_id = app_tenant_id() AND o.id = p_id AND o.kind = 'REPLY' AND o.status = 'QUEUED'
     AND (o.provider IS NULL OR (o.provider = p_provider AND o.updated_at < now() - interval '2 minutes'))
     AND app_member_can(app_tenant_id(), 'inquiry.reply', 'write')
     AND NOT EXISTS (SELECT 1 FROM suppression_list s WHERE s.tenant_id = o.tenant_id AND s.email = o.to_email)
     AND NOT EXISTS (SELECT 1 FROM inquiry_setting s WHERE s.tenant_id = o.tenant_id AND s.sending_paused_at IS NOT NULL)
     AND NOT EXISTS (SELECT 1 FROM inquiry i WHERE i.tenant_id = o.tenant_id AND i.id = o.inquiry_id AND i.status = 'SPAM')
  RETURNING *
$$;

CREATE FUNCTION d3_record_outbound_result(p_id uuid, p_provider_message_id text, p_failure text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE outbound_message
     SET status = CASE WHEN p_provider_message_id IS NULL THEN 'FAILED' ELSE 'SENT' END,
         provider_message_id = p_provider_message_id,
         failure_reason = CASE WHEN p_provider_message_id IS NULL THEN left(coalesce(p_failure, 'send_failed'), 500) END
   WHERE tenant_id = app_tenant_id() AND id = p_id AND status = 'QUEUED' AND provider IS NOT NULL
     AND app_member_can(app_tenant_id(), 'inquiry.reply', 'write')
$$;

REVOKE ALL ON FUNCTION d3_claim_outbound_reply(uuid, text), d3_record_outbound_result(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION d3_claim_outbound_reply(uuid, text), d3_record_outbound_result(uuid, text, text) TO app_user;

-- outbound_message forces row security, so the functions run as app_platform and filter by the caller's tenant themselves
GRANT EXECUTE ON FUNCTION app_user_id(), app_member_can(uuid, text, text) TO app_platform;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION d3_claim_outbound_reply(uuid, text) OWNER TO app_platform;
ALTER FUNCTION d3_record_outbound_result(uuid, text, text) OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
