-- A6-05: the saved "unread reminder" time is used. a6_scan as in 1396 plus that reminder; the hourly job is unchanged, so a
-- reminder comes up to about an hour after the saved time.
GRANT CREATE ON SCHEMA public TO app_platform;
SET LOCAL ROLE app_platform;
CREATE OR REPLACE FUNCTION a6_scan() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  -- inquiry still NEW after the workspace's escalation time (default 30 minutes): tell the admins
  PERFORM a6_emit(i.tenant_id, 'inquiry.unattended', 'inquiry.unattended:' || i.id, jsonb_build_object('inquiryId', i.id), ARRAY['member.manage'])
     FROM inquiry i
     LEFT JOIN notification_pref p ON p.tenant_id = i.tenant_id AND p.user_id IS NULL AND p.event_type = '*'
    WHERE i.status = 'NEW' AND NOT i.is_test AND i.intake_signals ->> 'entryKind' IS DISTINCT FROM 'SUBSCRIBE'
      AND i.received_at <= now() - make_interval(mins => coalesce(p.inquiry_escalate_minutes, 30))
      AND i.received_at > greatest(now() - interval '2 days', a6_activated_at());
  -- A6-05 unread reminder (default 5 minutes): the new-inquiry notice of a still unhandled inquiry has been opened by nobody.
  -- Once per inquiry, to those told about it, leaving out whoever just got the escalation above.
  PERFORM a6_emit(i.tenant_id, 'inquiry.unattended', 'inquiry.unread:' || i.id, jsonb_build_object('inquiryId', i.id, 'kind', 'unread'),
                  ARRAY[]::text[], n.user_id)
     FROM inquiry i
     JOIN notification n ON n.tenant_id = i.tenant_id AND n.dedupe_key = 'inquiry.received:' || i.id
     LEFT JOIN notification_pref p ON p.tenant_id = i.tenant_id AND p.user_id IS NULL AND p.event_type = '*'
    WHERE i.status = 'NEW' AND NOT i.is_test AND i.intake_signals ->> 'entryKind' IS DISTINCT FROM 'SUBSCRIBE'
      AND i.received_at <= now() - make_interval(mins => coalesce(p.inquiry_remind_minutes, 5))
      AND i.received_at > greatest(now() - interval '2 days', a6_activated_at())
      AND NOT EXISTS (SELECT 1 FROM notification r WHERE r.tenant_id = i.tenant_id AND r.read_at IS NOT NULL
            AND r.dedupe_key = 'inquiry.received:' || i.id)
      AND NOT EXISTS (SELECT 1 FROM notification s WHERE s.tenant_id = i.tenant_id
            AND (s.dedupe_key = 'inquiry.unread:' || i.id OR (s.user_id = n.user_id AND s.dedupe_key = 'inquiry.unattended:' || i.id)));
  PERFORM a6_emit(k.tenant_id, 'kyb.decided', 'kyb.decided:' || k.id || ':' || k.review_round || ':' || k.status,
                  jsonb_build_object('case_id', k.id, 'result', k.status), ARRAY['member.manage'])
     FROM kyb_case k
    WHERE k.status IN ('APPROVED', 'NEEDS_INFO', 'REJECTED') AND k.decided_at > greatest(now() - interval '2 days', a6_activated_at());
  -- certificate expiry: once at 30 days and once at 7
  PERFORM a6_emit(c.tenant_id, 'certificate.expiring',
                  'certificate.expiring:' || c.id || ':' || CASE WHEN c.valid_until - current_date <= 7 THEN 7 ELSE 30 END,
                  jsonb_build_object('certificate_id', c.id, 'days_left', c.valid_until - current_date), ARRAY['member.manage'])
     FROM certificate c
    WHERE c.valid_until BETWEEN current_date AND current_date + 30;
  -- monthly total budget used up, counted the way the charge function counts it
  PERFORM a6_emit(b.tenant_id, 'budget.reached', 'budget.reached:TOTAL:' || to_char(now(), 'YYYY-MM'),
                  jsonb_build_object('scope', b.scope), ARRAY['wallet.manage'])
     FROM budget b
    WHERE b.scope = 'TOTAL' AND b.period = 'MONTHLY' AND b.limit_micros > 0 AND b.limit_micros <= (
          SELECT coalesce(sum(u.amount_micros), 0) FROM usage_charge u
            LEFT JOIN hold h ON h.tenant_id = u.tenant_id AND h.id = u.hold_id
           WHERE u.tenant_id = b.tenant_id AND u.occurred_at >= date_trunc('month', now()) AND u.task_key <> 'sandbox.test_charge'
             AND (u.hold_id IS NULL OR h.status = 'SETTLED'));
  -- money received (written by the routes that record it), the unpaid-balance reminder of order tracking and the
  -- account-recovery alert are written in-app only; give them the e-mail the member chose
  PERFORM a6_queue_mail(n.id) FROM notification n
    WHERE n.event_type IN ('payment.succeeded', 'payment.balance_due', 'security.alert') AND n.created_at > greatest(now() - interval '2 days', a6_activated_at());
END $$;
RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;
