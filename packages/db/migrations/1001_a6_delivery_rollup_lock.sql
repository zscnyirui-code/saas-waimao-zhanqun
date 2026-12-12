-- A6-06：不同渠道的回执可以同时写入；不能用等待前的快照覆盖已确认的送达和首次发送时刻。
CREATE OR REPLACE FUNCTION a6_delivery_rollup() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- 不与子行外键检查的 KEY SHARE 冲突；同一通知的汇总逐个完成。
  -- 锁与聚合必须是两条语句：READ COMMITTED 下等待者要用拿锁后的新快照重读全部送达。
  PERFORM 1 FROM notification n
   WHERE n.tenant_id = NEW.tenant_id AND n.id = NEW.notification_id
     FOR NO KEY UPDATE;

  UPDATE notification n
     SET status = s.status, sent_at = s.first_sent
    FROM (SELECT CASE WHEN bool_or(d.status = 'DELIVERED') THEN 'DELIVERED'
                      WHEN bool_or(d.status = 'SENT') THEN 'SENT'
                      WHEN bool_or(d.status = 'QUEUED') THEN 'QUEUED'
                      ELSE 'FAILED' END AS status,
                 min(d.sent_at) AS first_sent
            FROM notification_delivery d
           WHERE d.tenant_id = NEW.tenant_id AND d.notification_id = NEW.notification_id) s
   WHERE n.tenant_id = NEW.tenant_id AND n.id = NEW.notification_id
     AND (n.status, n.sent_at) IS DISTINCT FROM (s.status, s.first_sent);
  RETURN NULL;
END $$;
