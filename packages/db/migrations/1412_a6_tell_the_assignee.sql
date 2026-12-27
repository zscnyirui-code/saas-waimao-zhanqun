-- A6-03 · D2-04: a colleague who is assigned an inquiry is told (bell and e-mail, by their own preferences), and the e-mail
-- about a buyer's mailed answer also goes to the assignee. Both use the A6 path of 1396, sent by the hourly job.

-- One notice per change of assignee made by a member. Nothing for taking an inquiry oneself, nor for the automatic
-- assignment of a new website inquiry: that member gets the new-inquiry notice.
CREATE FUNCTION a6_on_inquiry_assigned() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM a6_emit(NEW.tenant_id, 'inquiry.assigned', 'inquiry.assigned:' || NEW.id || ':' || gen_random_uuid(),
                  jsonb_build_object('inquiryId', NEW.id), ARRAY[]::text[], NEW.assignee_id);
  RETURN NULL;
END $$;
CREATE TRIGGER inquiry_notify_assigned AFTER UPDATE OF assignee_id ON inquiry
  FOR EACH ROW WHEN (NEW.assignee_id IS DISTINCT FROM OLD.assignee_id AND NEW.assignee_id <> app_user_id()
    AND NOT NEW.is_test AND NEW.status <> 'SPAM')
  EXECUTE FUNCTION a6_on_inquiry_assigned();

-- d3_store_inbound_mail (1354) writes the in-app notice; this queues the assignee's e-mail for it. Not when the copy of
-- the answer itself already goes to that mailbox, or when the assignee wrote the message.
CREATE FUNCTION a6_mail_assignee_of_buyer_reply() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM a6_queue_mail(NEW.id)
     FROM inbound_message m
     JOIN inquiry i ON i.tenant_id = m.tenant_id AND i.id = m.inquiry_id AND i.assignee_id = NEW.user_id
     JOIN user_account u ON u.id = i.assignee_id
     LEFT JOIN outbound_message o ON o.tenant_id = m.tenant_id AND o.id = m.copy_message_id
    WHERE m.tenant_id = NEW.tenant_id AND 'inquiry.buyer_replied:' || m.id = NEW.dedupe_key
      AND lower(u.email) IS DISTINCT FROM o.to_email AND lower(u.email) <> m.from_email;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'buyer-reply e-mail for notification % failed: %', NEW.id, SQLERRM;
  RETURN NULL;
END $$;
CREATE TRIGGER notification_mail_assignee AFTER INSERT ON notification
  FOR EACH ROW WHEN (NEW.event_type = 'inquiry.buyer_replied') EXECUTE FUNCTION a6_mail_assignee_of_buyer_reply();

REVOKE ALL ON FUNCTION a6_on_inquiry_assigned(), a6_mail_assignee_of_buyer_reply() FROM PUBLIC;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION a6_on_inquiry_assigned() OWNER TO app_platform;
ALTER FUNCTION a6_mail_assignee_of_buyer_reply() OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
