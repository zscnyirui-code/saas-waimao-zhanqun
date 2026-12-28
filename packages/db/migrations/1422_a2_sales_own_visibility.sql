-- A2-06 in the database: with the workspace switch on, a SALES member's own session reads only inquiries assigned to them,
-- the quotes they made or whose inquiry is theirs, the payment requests of those quotes, and booth leads of their inquiries.
-- Everyone else, buyers (app_public), platform jobs and sessions without a member are unaffected.

GRANT CREATE ON SCHEMA public TO app_platform;
SET LOCAL ROLE app_platform;

CREATE FUNCTION app_own_inquiries_only() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM membership m JOIN tenant t ON t.id = m.tenant_id
                  WHERE m.tenant_id = app_tenant_id() AND m.user_id = app_user_id()
                    AND m.role = 'SALES' AND t.sales_sees_own_inquiries_only)
$$;

-- The next quote number counts every quote of the workspace, also those the sending member cannot see.
CREATE FUNCTION e1_next_quote_number(p_tenant uuid, p_kind text, p_year smallint) RETURNS integer
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce(max(q.number_seq), 0) + 1 FROM quote q
   WHERE q.tenant_id = p_tenant AND q.kind = p_kind AND q.number_year = p_year
     AND p_tenant = coalesce(app_tenant_id(), p_tenant)
$$;

-- A chat is a member's only when it has a lead of theirs and none of a colleague's: the second half must see those.
CREATE FUNCTION d5_chat_has_colleague_lead(p_conversation uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM inquiry o WHERE o.tenant_id = app_tenant_id() AND o.conversation_id = p_conversation
                    AND o.assignee_id <> app_user_id())
$$;

-- A handoff moves inquiries out of the member's own sight, which a plain UPDATE under the policy below cannot do.
-- A restricted member moves only the ones assigned to them.
CREATE FUNCTION d4_hand_off_inquiries(p_contact uuid, p_to uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE inquiry SET assignee_id = p_to
   WHERE tenant_id = app_tenant_id() AND contact_id = p_contact AND status NOT IN ('WON', 'LOST', 'SPAM')
     AND app_member_can(app_tenant_id(), 'inquiry.reply', 'write')
     AND EXISTS (SELECT 1 FROM membership m WHERE m.tenant_id = app_tenant_id() AND m.user_id = p_to AND m.status = 'ACTIVE' AND m.role <> 'VIEWER')
     AND (NOT app_own_inquiries_only() OR assignee_id = app_user_id())
$$;

-- Saving a reply draft answers "not yours" rather than "not there" for an inquiry of the workspace.
CREATE FUNCTION d4_inquiry_is_in_workspace(p_inquiry uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM inquiry WHERE tenant_id = app_tenant_id() AND id = p_inquiry AND is_test = false)
$$;

-- A quote without an inquiry goes with its customer: the member added them or was the last they were handed to. Holding one
-- of the customer's inquiries is enough only for a quote no other sales member made, as two of them can share a customer.
CREATE FUNCTION d4_customer_quote_is_mine(p_contact uuid, p_maker uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM contact c WHERE c.tenant_id = app_tenant_id() AND c.id = p_contact
    AND (c.created_by = app_user_id()
         OR (EXISTS (SELECT 1 FROM inquiry i WHERE i.tenant_id = c.tenant_id AND i.contact_id = c.id AND i.assignee_id = app_user_id())
             AND NOT EXISTS (SELECT 1 FROM membership m WHERE m.tenant_id = c.tenant_id AND m.user_id = p_maker AND m.role = 'SALES'))
         OR (SELECT al.metadata->>'toMemberId' FROM audit_log al
              WHERE al.tenant_id = c.tenant_id AND al.action = 'contact.handoff' AND al.target_id = c.id
              ORDER BY al.created_at DESC, al.id DESC LIMIT 1) = app_user_id()::text))
$$;

-- A later version of a quote the member made, whoever saved it.
CREATE FUNCTION e1_quote_revises_mine(p_revises uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH RECURSIVE earlier AS (
    SELECT created_by, revises_quote_id FROM quote WHERE tenant_id = app_tenant_id() AND id = p_revises
    UNION ALL
    SELECT q.created_by, q.revises_quote_id FROM quote q JOIN earlier e ON q.id = e.revises_quote_id WHERE q.tenant_id = app_tenant_id()
  )
  SELECT EXISTS (SELECT 1 FROM earlier WHERE created_by = app_user_id())
$$;

-- grants are made by the owner of the functions: the migration's own role cannot
REVOKE ALL ON FUNCTION app_own_inquiries_only(), e1_next_quote_number(uuid, text, smallint), d5_chat_has_colleague_lead(uuid),
  d4_hand_off_inquiries(uuid, uuid), d4_inquiry_is_in_workspace(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_own_inquiries_only() TO app_user;
GRANT EXECUTE ON FUNCTION e1_next_quote_number(uuid, text, smallint) TO app_user, app_platform;
GRANT EXECUTE ON FUNCTION d5_chat_has_colleague_lead(uuid), d4_hand_off_inquiries(uuid, uuid),
  d4_inquiry_is_in_workspace(uuid) TO app_user;
REVOKE ALL ON FUNCTION d4_customer_quote_is_mine(uuid, uuid), e1_quote_revises_mine(uuid), e_tenant_can_collect(uuid), c7_public_site_state() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION d4_customer_quote_is_mine(uuid, uuid), e1_quote_revises_mine(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION e_tenant_can_collect(uuid) TO app_public, app_user, app_platform;
GRANT EXECUTE ON FUNCTION c7_public_site_state() TO app_public;

RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;

DO $do$
DECLARE
  def text := pg_get_functiondef('trg_quote_guard()'::regprocedure);
  old text := 'SELECT coalesce(max(q.number_seq), 0) + 1 INTO NEW.number_seq
      FROM quote q WHERE q.tenant_id = NEW.tenant_id AND q.kind = NEW.kind AND q.number_year = v_year;';
BEGIN
  IF position(old IN def) = 0 THEN
    RAISE EXCEPTION 'trg_quote_guard is not the version this migration expects';
  END IF;
  EXECUTE replace(def, old, 'NEW.number_seq := e1_next_quote_number(NEW.tenant_id, NEW.kind, v_year);');
END $do$;

CREATE POLICY own_only_read ON inquiry AS RESTRICTIVE FOR SELECT TO app_user
  USING (NOT (SELECT app_own_inquiries_only()) OR assignee_id = app_user_id());

-- the inquiry subquery is itself read under the policy above
CREATE POLICY own_only_read ON quote AS RESTRICTIVE FOR SELECT TO app_user
  USING (NOT (SELECT app_own_inquiries_only()) OR created_by = app_user_id()
         OR EXISTS (SELECT 1 FROM inquiry i WHERE i.tenant_id = quote.tenant_id AND i.id = quote.inquiry_id)
         OR (revises_quote_id IS NOT NULL AND e1_quote_revises_mine(revises_quote_id))
         OR (inquiry_id IS NULL AND contact_id IS NOT NULL AND d4_customer_quote_is_mine(contact_id, created_by)));

CREATE POLICY own_only_read ON payment_request AS RESTRICTIVE FOR SELECT TO app_user
  USING (tenant_id = app_tenant_id() AND (NOT (SELECT app_own_inquiries_only())
         OR EXISTS (SELECT 1 FROM quote q WHERE q.tenant_id = payment_request.tenant_id AND q.id = payment_request.quote_id)));

-- a social message that became an inquiry is read like that inquiry
CREATE POLICY own_only_read ON social_interaction AS RESTRICTIVE FOR SELECT TO app_user
  USING (tenant_id = app_tenant_id() AND (NOT (SELECT app_own_inquiries_only()) OR converted_inquiry_id IS NULL
         OR EXISTS (SELECT 1 FROM inquiry i WHERE i.tenant_id = social_interaction.tenant_id AND i.id = social_interaction.converted_inquiry_id)));

-- a lead captured in this transaction stays readable to the one capturing it, before its inquiry is written
CREATE POLICY own_only_read ON trade_show_lead AS RESTRICTIVE FOR SELECT TO app_user
  USING (tenant_id = app_tenant_id() AND (NOT (SELECT app_own_inquiries_only()) OR created_at = now()
         OR EXISTS (SELECT 1 FROM inquiry i WHERE i.tenant_id = trade_show_lead.tenant_id
                       AND i.external_ref = 'show:' || trade_show_lead.show_id || ':lead:' || trade_show_lead.id)));

CREATE POLICY own_only_read ON trade_show_followup_task AS RESTRICTIVE FOR SELECT TO app_user
  USING (tenant_id = app_tenant_id() AND (NOT (SELECT app_own_inquiries_only())
         OR EXISTS (SELECT 1 FROM trade_show_lead l WHERE l.tenant_id = trade_show_followup_task.tenant_id
                       AND l.id = trade_show_followup_task.lead_id)));
