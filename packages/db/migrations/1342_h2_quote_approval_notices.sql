-- H2-06: a quote waiting for approval tells the members who may decide it, the author hears the outcome, and a waiting
-- request is reminded once before it expires, then closed by default (nothing is sent). Uses the A6 path of 1225
-- (a6_emit), so preferences, quiet hours and the digest apply. No payload carries an amount.

-- one event to every active member who may send quotes in this workspace, except the person who asked
CREATE FUNCTION h2_tell_quote_deciders(p_tenant uuid, p_event text, p_approval uuid, p_quote uuid, p_requester text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT a6_emit(p_tenant, p_event, p_event || ':' || p_approval,
                 jsonb_build_object('kind', 'quote_approval', 'quoteId', p_quote), ARRAY[]::text[], m.user_id)
    FROM membership m
   WHERE m.tenant_id = p_tenant AND m.status = 'ACTIVE' AND m.user_id::text IS DISTINCT FROM p_requester
     AND (app_permission_marks('quote.send') ->> m.role = 'W'
          OR (app_permission_marks('quote.send') ->> m.role = 'G' AND EXISTS (
                SELECT 1 FROM role_grant g WHERE g.tenant_id = p_tenant AND g.membership_id = m.id
                   AND g.permission = 'quote.send' AND g.revoked_at IS NULL)))
$$;

CREATE FUNCTION h2_tell_quote_author(p_tenant uuid, p_run uuid, p_approval uuid, p_quote uuid, p_outcome text, p_reason text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT a6_emit(p_tenant, 'quote.approval_' || p_outcome, 'quote.approval_' || p_outcome || ':' || p_approval,
                 jsonb_strip_nulls(jsonb_build_object('kind', 'quote_approval', 'quoteId', p_quote, 'reason', p_reason)),
                 ARRAY[]::text[], (r.trigger_info ->> 'requestedBy')::uuid)
    FROM workflow_run r WHERE r.tenant_id = p_tenant AND r.id = p_run
$$;

CREATE FUNCTION h2_on_quote_approval() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM h2_tell_quote_deciders(NEW.tenant_id, 'quote.approval_requested', NEW.id, NEW.subject_id,
      (SELECT r.trigger_info ->> 'requestedBy' FROM workflow_run r WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.run_id));
  ELSE
    PERFORM h2_tell_quote_author(NEW.tenant_id, NEW.run_id, NEW.id, NEW.subject_id, lower(NEW.status),
      CASE WHEN NEW.status = 'REJECTED' THEN NEW.decision_note END);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER approval_request_notify_quote AFTER INSERT ON approval_request
  FOR EACH ROW WHEN (NEW.subject_type = 'QUOTE' AND NEW.status = 'PENDING') EXECUTE FUNCTION h2_on_quote_approval();
CREATE TRIGGER approval_request_notify_quote_decided AFTER UPDATE OF status ON approval_request
  FOR EACH ROW WHEN (NEW.subject_type = 'QUOTE' AND OLD.status = 'PENDING' AND NEW.status IN ('APPROVED', 'REJECTED'))
  EXECUTE FUNCTION h2_on_quote_approval();

-- An approver may also open the waiting quote and send it: the request is withdrawn in that same transaction.
CREATE FUNCTION h2_on_quote_sent_while_waiting() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM h2_tell_quote_author(a.tenant_id, a.run_id, a.id, a.subject_id, 'approved', NULL)
     FROM approval_request a
    WHERE a.tenant_id = NEW.tenant_id AND a.subject_type = 'QUOTE' AND a.subject_id = NEW.id
      AND a.status = 'EXPIRED' AND a.decision_note = 'WITHDRAWN' AND a.decided_at = now();
  RETURN NULL;
END $$;
CREATE TRIGGER quote_notify_sent_while_waiting AFTER UPDATE OF status ON quote
  FOR EACH ROW WHEN (OLD.status = 'DRAFT' AND NEW.status = 'SENT') EXECUTE FUNCTION h2_on_quote_sent_while_waiting();

-- Run by the hourly job. One reminder in the last 24 hours; an expired request is closed and its author told.
CREATE FUNCTION h2_scan_quote_approvals() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  a record;
BEGIN
  PERFORM h2_tell_quote_deciders(p.tenant_id, 'quote.approval_reminder', p.id, p.subject_id, r.trigger_info ->> 'requestedBy')
     FROM approval_request p LEFT JOIN workflow_run r ON r.tenant_id = p.tenant_id AND r.id = p.run_id
    WHERE p.subject_type = 'QUOTE' AND p.status = 'PENDING' AND p.expires_at > now() AND p.expires_at <= now() + interval '24 hours';
  FOR a IN
    UPDATE approval_request SET status = 'EXPIRED', decided_at = now(), decision_note = 'TIMEOUT'
     WHERE subject_type = 'QUOTE' AND status = 'PENDING' AND expires_at <= now()
    RETURNING id, tenant_id, run_id, step_id, subject_id
  LOOP
    UPDATE workflow_step SET status = 'SKIPPED', finished_at = now() WHERE tenant_id = a.tenant_id AND id = a.step_id;
    UPDATE workflow_run SET status = 'CANCELLED', finished_at = now() WHERE tenant_id = a.tenant_id AND id = a.run_id;
    PERFORM h2_tell_quote_author(a.tenant_id, a.run_id, a.id, a.subject_id, 'expired', NULL);
  END LOOP;
END $$;

REVOKE ALL ON FUNCTION h2_tell_quote_deciders(uuid, text, uuid, uuid, text), h2_tell_quote_author(uuid, uuid, uuid, uuid, text, text),
  h2_on_quote_approval(), h2_on_quote_sent_while_waiting(), h2_scan_quote_approvals() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION h2_scan_quote_approvals() TO app_platform;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION h2_tell_quote_deciders(uuid, text, uuid, uuid, text) OWNER TO app_platform;
ALTER FUNCTION h2_tell_quote_author(uuid, uuid, uuid, uuid, text, text) OWNER TO app_platform;
ALTER FUNCTION h2_on_quote_approval() OWNER TO app_platform;
ALTER FUNCTION h2_on_quote_sent_while_waiting() OWNER TO app_platform;
ALTER FUNCTION h2_scan_quote_approvals() OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
