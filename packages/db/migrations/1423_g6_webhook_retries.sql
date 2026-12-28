-- G6-03: a webhook delivery that fails is tried again, with growing pauses, until its limit. The pause and the limit are
-- the sender's (packages/db-repositories/src/tenant-webhook-dispatch.ts); this keeps the count and the next time.
ALTER TABLE tenant_webhook_delivery
  ADD COLUMN attempts        int NOT NULL DEFAULT 1 CHECK (attempts >= 1),
  ADD COLUMN next_attempt_at timestamptz;

COMMENT ON COLUMN tenant_webhook_delivery.attempts IS 'G6-03 已发送次数（含第一次）';
COMMENT ON COLUMN tenant_webhook_delivery.next_attempt_at IS 'G6-03 下一次自动重试时间；为空表示不再自动重试';

-- every failed send is due again a minute later, whichever path recorded it
CREATE FUNCTION g6_schedule_first_webhook_retry() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  NEW.next_attempt_at := now() + interval '1 minute';
  RETURN NEW;
END $$;
CREATE TRIGGER tenant_webhook_delivery_first_retry BEFORE INSERT ON tenant_webhook_delivery
  FOR EACH ROW WHEN (NEW.delivery_status = 'FAILED') EXECUTE FUNCTION g6_schedule_first_webhook_retry();

CREATE INDEX tenant_webhook_delivery_due ON tenant_webhook_delivery (next_attempt_at) WHERE next_attempt_at IS NOT NULL;
