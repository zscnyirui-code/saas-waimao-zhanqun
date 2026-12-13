-- D2-05：排队时草稿已经标成 SENT，不等于平台已发出。仅在正式回复第一次交给发信方时
-- 记录首响；不改询盘状态，不回填历史记录，也不把自动回执或转发算作人工回复。
CREATE FUNCTION d2_record_platform_first_reply() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE inquiry
     SET first_replied_at = NEW.sent_at
   WHERE tenant_id = NEW.tenant_id AND id = NEW.inquiry_id
     AND NOT is_test AND first_replied_at IS NULL;
  RETURN NULL;
END $$;

CREATE TRIGGER outbound_message_record_first_reply
  AFTER UPDATE OF status ON outbound_message
  FOR EACH ROW WHEN (NEW.kind = 'REPLY' AND OLD.status = 'QUEUED' AND NEW.status = 'SENT')
  EXECUTE FUNCTION d2_record_platform_first_reply();
