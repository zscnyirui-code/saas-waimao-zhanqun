-- D3-10: the per-tenant daily limit on platform-sent buyer mail. inquiry_setting.daily_send_limit is set by the platform;
-- empty means 100. A day is a UTC day. Failed and suppressed rows never reached a buyer and are not counted.
CREATE FUNCTION d3_daily_send_state(p_tenant uuid, OUT sent_today int, OUT daily_limit int)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT (SELECT count(*)::int FROM outbound_message o
           WHERE o.tenant_id = p_tenant AND o.kind IN ('RECEIPT', 'REPLY') AND o.status NOT IN ('FAILED', 'SUPPRESSED')
             AND o.created_at >= date_trunc('day', now(), 'UTC')),
         coalesce((SELECT s.daily_send_limit FROM inquiry_setting s WHERE s.tenant_id = p_tenant), 100)
$$;
REVOKE ALL ON FUNCTION d3_daily_send_state(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION d3_daily_send_state(uuid) TO app_user, app_platform;

-- Only a member's reply is refused; receipts count towards the limit but an inquiry intake must never fail because of it.
CREATE FUNCTION trg_outbound_message_daily_cap() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  -- two replies queued at once are counted one after the other
  PERFORM pg_advisory_xact_lock(hashtextextended('d3_daily_cap:' || NEW.tenant_id::text, 0));
  IF EXISTS (SELECT 1 FROM d3_daily_send_state(NEW.tenant_id) s WHERE s.sent_today >= s.daily_limit) THEN
    -- 23505 is what the send, resend and retry routes already answer with 409
    RAISE EXCEPTION '今天的平台代发已暂停：已达到本租户每日代发上限，请明天再发，或复制后用自己的邮件客户端发送' USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER outbound_message_daily_cap BEFORE INSERT ON outbound_message
  FOR EACH ROW WHEN (NEW.kind = 'REPLY') EXECUTE FUNCTION trg_outbound_message_daily_cap();

GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION trg_outbound_message_daily_cap() OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
