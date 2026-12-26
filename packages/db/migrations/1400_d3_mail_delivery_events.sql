-- D3-10: what the mail provider reports about a platform-sent mail (delivered, bounced, complained). The webhook route
-- verifies the provider's signature and calls this one function. An event names only the provider's message id: the tenant
-- and the address come from our own row. A permanent bounce or a complaint puts the address on that merchant's do-not-send
-- list; a permanent-bounce or complaint rate of the member-sent replies over the limit pauses platform sending for that
-- merchant only (receipts go to addresses anyone can type into the public form, so they never count).

-- When a pause was last lifted: mails sent before that no longer count. Set by the database, however the pause is lifted.
ALTER TABLE inquiry_setting ADD COLUMN sending_resumed_at timestamptz;
COMMENT ON COLUMN inquiry_setting.sending_resumed_at IS 'D3-10 the last time a sending pause was lifted; the bounce and complaint rates count only mails sent after it';
CREATE FUNCTION trg_inquiry_setting_resumed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.sending_resumed_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER inquiry_setting_resumed BEFORE UPDATE OF sending_paused_at ON inquiry_setting
  FOR EACH ROW WHEN (OLD.sending_paused_at IS NOT NULL AND NEW.sending_paused_at IS NULL)
  EXECUTE FUNCTION trg_inquiry_setting_resumed();

-- Same guard as in 0540 with one more step: a mail that bounced for a while, arrived and was then reported as spam.
CREATE OR REPLACE FUNCTION trg_outbound_message_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_reason text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'QUEUED' THEN
      RAISE EXCEPTION '代发邮件只能从“排队”建起';
    END IF;
    NEW.sent_at := NULL;
    -- D3-10 代发暂停期间不再给买家发信（转给商户自己邮箱的转发照常）
    IF NEW.kind IN ('RECEIPT', 'REPLY') AND EXISTS (
         SELECT 1 FROM inquiry_setting s WHERE s.tenant_id = NEW.tenant_id AND s.sending_paused_at IS NOT NULL) THEN
      RAISE EXCEPTION '本租户的平台代发已暂停（退信率或投诉率超标），请复制或用自己的邮件客户端发送';
    END IF;
    -- D3-10 不再发送名单：成员点发送时直接报错；自动的回执、转发记为 SUPPRESSED，不发
    SELECT s.reason INTO v_reason FROM suppression_list s WHERE s.tenant_id = NEW.tenant_id AND s.email = NEW.to_email;
    IF v_reason IS NOT NULL THEN
      IF NEW.kind = 'REPLY' THEN
        RAISE EXCEPTION '收件人在不再发送名单里（%），不能经平台代发', v_reason;
      END IF;
      NEW.status := 'SUPPRESSED';
      NEW.failure_reason := 'suppressed:' || lower(v_reason);
    END IF;
    RETURN NEW;
  END IF;

  -- 内容写定不改：点发送时看到的就是发出去的
  IF ROW(NEW.tenant_id, NEW.inquiry_id, NEW.reply_draft_id, NEW.kind, NEW.from_email, NEW.from_name, NEW.to_email, NEW.reply_to_email,
         NEW.subject, NEW.body_text, NEW.body_html, NEW.attachments, NEW.idempotency_key, NEW.approved_by, NEW.approved_at, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.tenant_id, OLD.inquiry_id, OLD.reply_draft_id, OLD.kind, OLD.from_email, OLD.from_name, OLD.to_email, OLD.reply_to_email,
         OLD.subject, OLD.body_text, OLD.body_html, OLD.attachments, OLD.idempotency_key, OLD.approved_by, OLD.approved_at, OLD.created_at)
     OR (NEW.conversation_id IS DISTINCT FROM OLD.conversation_id AND NEW.conversation_id IS NOT NULL) THEN
    RAISE EXCEPTION '代发邮件的内容与收发人写定后不可改';
  END IF;
  IF (OLD.provider IS NOT NULL AND NEW.provider IS DISTINCT FROM OLD.provider)
     OR (OLD.provider_message_id IS NOT NULL AND NEW.provider_message_id IS DISTINCT FROM OLD.provider_message_id)
     OR (OLD.sent_at IS NOT NULL AND NEW.sent_at IS DISTINCT FROM OLD.sent_at) THEN
    RAISE EXCEPTION '发信方、发信方的消息编号、发出时间写定后不可改';
  END IF;

  -- 投递状态只能往前走；同一状态重复到达（回调重放）不算变化
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT (
         (OLD.status = 'QUEUED'    AND NEW.status IN ('SENT', 'FAILED', 'SUPPRESSED'))
      OR (OLD.status = 'SENT'      AND NEW.status IN ('DELIVERED', 'BOUNCED', 'COMPLAINED', 'FAILED'))
      OR (OLD.status = 'DELIVERED' AND NEW.status IN ('BOUNCED', 'COMPLAINED'))
      OR (OLD.status = 'BOUNCED' AND OLD.failure_reason = 'bounce:transient' AND NEW.status = 'COMPLAINED')) THEN
      RAISE EXCEPTION '代发邮件的状态不能从 % 变成 %', OLD.status, NEW.status;
    END IF;
    IF NEW.status = 'SENT' THEN
      NEW.sent_at := now();
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- Returns false when no mail of ours has this message id (nothing is written then).
CREATE FUNCTION d3_record_delivery_event(p_provider_message_id text, p_event text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  -- The rates are R-116 (bounce 5 %, complaint 0.1 %). Window and minimums are chosen here; the owner may change them.
  c_window      constant interval := interval '30 days';
  c_min_sent    constant int      := 20;
  c_min_events  constant int      := 2; -- different buyers, so one person cannot stop a workspace's mail
  c_bounce_rate constant numeric  := 0.05;
  c_complaint_rate constant numeric := 0.001;
  v_mail       outbound_message%ROWTYPE;
  v_sent       int;
  v_bounced    int;
  v_complained int;
  v_pause      text;
BEGIN
  IF p_event IS NULL OR p_event NOT IN ('DELIVERED', 'HARD_BOUNCE', 'SOFT_BOUNCE', 'COMPLAINT') THEN
    RAISE EXCEPTION 'invalid delivery event' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_mail FROM outbound_message o
   WHERE o.provider = 'resend' AND o.provider_message_id = p_provider_message_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  -- events arrive late and more than once: the status only moves forward
  IF p_event = 'DELIVERED' THEN
    UPDATE outbound_message SET status = 'DELIVERED' WHERE tenant_id = v_mail.tenant_id AND id = v_mail.id AND status = 'SENT';
    RETURN true;
  END IF;
  -- a complaint also counts when the mail bounced for a while first
  UPDATE outbound_message
     SET status = CASE WHEN p_event = 'COMPLAINT' THEN 'COMPLAINED' ELSE 'BOUNCED' END,
         failure_reason = CASE p_event WHEN 'COMPLAINT' THEN 'complaint' WHEN 'HARD_BOUNCE' THEN 'bounce:permanent' ELSE 'bounce:transient' END
   WHERE tenant_id = v_mail.tenant_id AND id = v_mail.id
     AND (status IN ('SENT', 'DELIVERED') OR (p_event = 'COMPLAINT' AND status = 'BOUNCED' AND failure_reason = 'bounce:transient'));
  -- a temporary bounce that turns out to be permanent
  IF p_event = 'HARD_BOUNCE' THEN
    UPDATE outbound_message SET failure_reason = 'bounce:permanent'
     WHERE tenant_id = v_mail.tenant_id AND id = v_mail.id AND status = 'BOUNCED' AND failure_reason = 'bounce:transient';
  END IF;

  IF p_event IN ('HARD_BOUNCE', 'COMPLAINT') THEN
    INSERT INTO suppression_list AS l (tenant_id, email, reason, source_outbound_id)
    VALUES (v_mail.tenant_id, v_mail.to_email, p_event, v_mail.id)
    ON CONFLICT (tenant_id, email) DO UPDATE SET reason = EXCLUDED.reason, source_outbound_id = EXCLUDED.source_outbound_id
      -- a manual entry could be deleted by the merchant
      WHERE l.reason = 'MANUAL';
  END IF;
  IF v_mail.kind <> 'REPLY' THEN
    RETURN true;
  END IF;

  -- two events of one merchant at once are counted one after the other
  PERFORM pg_advisory_xact_lock(hashtextextended('d3_delivery_rate:' || v_mail.tenant_id::text, 0));
  -- replies sent since the last lift; bounces and complaints count once per buyer address
  SELECT count(*)::int,
         count(DISTINCT lower(o.to_email)) FILTER (WHERE o.status = 'BOUNCED' AND o.failure_reason = 'bounce:permanent')::int,
         count(DISTINCT lower(o.to_email)) FILTER (WHERE o.status = 'COMPLAINED')::int
    INTO v_sent, v_bounced, v_complained
    FROM outbound_message o
   WHERE o.tenant_id = v_mail.tenant_id AND o.kind = 'REPLY'
     AND o.status IN ('SENT', 'DELIVERED', 'BOUNCED', 'COMPLAINED') AND o.sent_at > greatest(now() - c_window,
           (SELECT s.sending_resumed_at FROM inquiry_setting s WHERE s.tenant_id = v_mail.tenant_id));
  IF v_sent < c_min_sent THEN
    RETURN true;
  END IF;
  v_pause := CASE
    WHEN v_complained >= c_min_events AND v_complained >= v_sent * c_complaint_rate THEN 'COMPLAINT_RATE'
    WHEN v_bounced >= c_min_events AND v_bounced >= v_sent * c_bounce_rate THEN 'BOUNCE_RATE'
  END;
  IF v_pause IS NULL THEN
    RETURN true;
  END IF;
  -- the settings row may not exist yet; an earlier pause keeps its time and reason
  INSERT INTO inquiry_setting AS s (tenant_id, sending_paused_at, sending_pause_reason)
  VALUES (v_mail.tenant_id, now(), v_pause)
  ON CONFLICT (tenant_id) DO UPDATE SET sending_paused_at = now(), sending_pause_reason = EXCLUDED.sending_pause_reason
    WHERE s.sending_paused_at IS NULL;
  RETURN true;
END $$;

COMMENT ON FUNCTION d3_record_delivery_event(text, text) IS
  'D3-10: a signed delivery event of the mail provider moves the mail forward, lists dead or complaining addresses and pauses platform sending over the rate limit';

REVOKE ALL ON FUNCTION d3_record_delivery_event(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION d3_record_delivery_event(text, text) TO app_auth;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION d3_record_delivery_event(text, text) OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
