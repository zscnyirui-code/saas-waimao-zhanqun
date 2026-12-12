-- A6-06：渠道已经发出时，后续送达/失败回执可以补齐终态，但不能移动或抹去首次发送时刻。
-- 汇总取各渠道 sent_at 的最小值；仅修正今后的终态流转，不猜测或回填历史数据。
CREATE FUNCTION a6_keep_recorded_send_time() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.sent_at := OLD.sent_at;
  RETURN NEW;
END $$;

CREATE TRIGGER notification_delivery_keep_first_sent
  BEFORE UPDATE OF status ON notification_delivery
  FOR EACH ROW WHEN (OLD.status = 'SENT' AND NEW.status IN ('DELIVERED', 'FAILED')
                     AND OLD.sent_at IS DISTINCT FROM NEW.sent_at)
  EXECUTE FUNCTION a6_keep_recorded_send_time();
