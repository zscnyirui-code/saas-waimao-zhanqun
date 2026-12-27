-- 1403 · D1-04 An inquiry held for review is not spam. It stays stored as SPAM, so every rule that sends nothing for spam
-- still holds, but this column says that no member has confirmed it, and only confirmed spam is deleted after 30 days.
ALTER TABLE inquiry ADD COLUMN held_for_review boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN inquiry.held_for_review IS 'D1-04 隔离待复核：状态按 SPAM 存（不发信、不计数），但成员还没确认是垃圾，不按 30 天清理；离开 SPAM 时自动清掉';

-- Runs after inquiry_guard (0500), which gives anything that becomes SPAM 30 days and a restored inquiry its normal date.
CREATE OR REPLACE FUNCTION trg_inquiry_spam_purge() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_quoted boolean;
BEGIN
  NEW.held_for_review := NEW.held_for_review AND NEW.status = 'SPAM';
  IF NEW.status <> 'SPAM' THEN RETURN NEW; END IF;
  IF NEW.held_for_review THEN
    NEW.pii_purge_after := CASE WHEN OLD.status = 'SPAM' AND NOT OLD.held_for_review
      THEN greatest(OLD.pii_purge_after, ((NEW.received_at AT TIME ZONE 'UTC') + interval '12 months')::date)
      ELSE OLD.pii_purge_after END;
    RETURN NEW;
  END IF;
  IF NEW.pii_purge_after IS DISTINCT FROM OLD.pii_purge_after THEN RETURN NEW; END IF;
  v_quoted := EXISTS (SELECT 1 FROM quote q WHERE q.tenant_id = NEW.tenant_id AND q.inquiry_id = NEW.id);
  NEW.pii_purge_after := current_date + CASE WHEN v_quoted THEN 365 ELSE 30 END;
  RETURN NEW;
END $$;
DROP TRIGGER inquiry_spam_purge ON inquiry;
CREATE TRIGGER inquiry_spam_purge BEFORE UPDATE OF status, held_for_review ON inquiry
  FOR EACH ROW WHEN (NEW.status IS DISTINCT FROM OLD.status OR NEW.held_for_review IS DISTINCT FROM OLD.held_for_review)
  EXECUTE FUNCTION trg_inquiry_spam_purge();
