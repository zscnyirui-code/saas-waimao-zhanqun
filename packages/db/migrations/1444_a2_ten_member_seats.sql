-- R-061: a workspace without its own tenant.free_limit_members has ten member seats. The console has used ten all along
-- (DEFAULT_FREE_LIMIT_MEMBERS), 1185 used five when an invitation was looked at or accepted. Both bodies are those of
-- 1185 with the default changed; CREATE OR REPLACE keeps owner and grants, and the search path is stated as before.
GRANT CREATE ON SCHEMA public TO app_platform;
SET LOCAL ROLE app_platform;

CREATE OR REPLACE FUNCTION a2_inspect_member_invite_by_token(p_token_hash bytea)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_user_id        uuid := app_user_id();
  v_inv            record;
  v_active_seats   int := 0;
  v_seat_limit     int := 10;
  v_current_email  text := NULL;
  v_already_member boolean := false;
  v_workspace_name text;
BEGIN
  IF p_token_hash IS NULL OR octet_length(p_token_hash) <> 32 THEN
    RETURN jsonb_build_object('found', false, 'reason', 'invalid_token');
  END IF;

  SELECT mi.id,
         mi.tenant_id,
         mi.email,
         mi.role,
         mi.status,
         mi.expires_at,
         mi.accepted_by,
         t.legal_name,
         t.display_name_zh,
         t.free_limit_members
    INTO v_inv
    FROM member_invite mi
    JOIN tenant t ON t.id = mi.tenant_id
   WHERE mi.token_hash = p_token_hash
   LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('found', false, 'reason', 'invalid_token');
  END IF;

  SELECT count(*)::int INTO v_active_seats
    FROM membership m
   WHERE m.tenant_id = v_inv.tenant_id
     AND m.status = 'ACTIVE';

  v_seat_limit := COALESCE(v_inv.free_limit_members, 10);
  v_workspace_name := COALESCE(NULLIF(btrim(v_inv.legal_name), ''), v_inv.display_name_zh);

  IF v_user_id IS NOT NULL THEN
    SELECT lower(btrim(ua.email)) INTO v_current_email
      FROM user_account ua
     WHERE ua.id = v_user_id;

    SELECT EXISTS (
      SELECT 1 FROM membership m
       WHERE m.tenant_id = v_inv.tenant_id
         AND m.user_id = v_user_id
         AND m.status = 'ACTIVE'
    ) INTO v_already_member;
  END IF;

  RETURN jsonb_build_object(
    'found', true,
    'status', v_inv.status,
    'isExpired', (v_inv.expires_at <= now()),
    'workspaceName', v_workspace_name,
    'role', v_inv.role,
    'invitedEmail', v_inv.email,
    'expiresAt', v_inv.expires_at,
    'seatLimit', v_seat_limit,
    'activeSeats', v_active_seats,
    'currentEmail', v_current_email,
    'alreadyActiveMember', v_already_member,
    'acceptedByCurrentUser', (v_inv.status = 'ACCEPTED' AND v_user_id IS NOT NULL AND v_inv.accepted_by = v_user_id)
  );
END $$;

CREATE OR REPLACE FUNCTION a2_accept_member_invite_by_token(p_token_hash bytea)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_user_id        uuid := app_user_id();
  v_user_email     text;
  v_inv            record;
  v_tenant         record;
  v_active_seats   int := 0;
  v_seat_limit     int := 10;
  v_already_member boolean := false;
  v_membership_id  uuid;
  v_workspace_name text;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'authenticated user session required to accept invitation' USING ERRCODE = '42501';
  END IF;

  IF p_token_hash IS NULL OR octet_length(p_token_hash) <> 32 THEN
    RETURN jsonb_build_object('ok', false, 'state', 'invalid_token', 'code', 'invalid_token');
  END IF;

  SELECT lower(btrim(ua.email)) INTO v_user_email
    FROM user_account ua
   WHERE ua.id = v_user_id;

  SELECT mi.id, mi.tenant_id, mi.email, mi.role, mi.status, mi.expires_at, mi.accepted_by
    INTO v_inv
    FROM member_invite mi
   WHERE mi.token_hash = p_token_hash
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'state', 'invalid_token', 'code', 'invalid_token');
  END IF;

  SELECT t.id, t.legal_name, t.display_name_zh, t.free_limit_members
    INTO v_tenant
    FROM tenant t
   WHERE t.id = v_inv.tenant_id
   FOR UPDATE;

  v_workspace_name := COALESCE(NULLIF(btrim(v_tenant.legal_name), ''), v_tenant.display_name_zh);
  v_seat_limit := COALESCE(v_tenant.free_limit_members, 10);

  SELECT EXISTS (
    SELECT 1 FROM membership m
     WHERE m.tenant_id = v_inv.tenant_id
       AND m.user_id = v_user_id
       AND m.status = 'ACTIVE'
  ) INTO v_already_member;

  IF v_already_member THEN
    RETURN jsonb_build_object(
      'ok', false,
      'state', 'already_member',
      'code', 'already_member',
      'workspaceName', v_workspace_name,
      'role', v_inv.role,
      'invitedEmail', v_inv.email,
      'currentEmail', v_user_email,
      'expiresAt', v_inv.expires_at
    );
  END IF;

  IF v_inv.status <> 'PENDING' OR v_inv.expires_at <= now() THEN
    RETURN jsonb_build_object(
      'ok', false,
      'state', 'expired',
      'code', 'invite_expired',
      'workspaceName', v_workspace_name,
      'role', v_inv.role,
      'invitedEmail', v_inv.email,
      'currentEmail', v_user_email,
      'expiresAt', v_inv.expires_at
    );
  END IF;

  IF v_user_email IS NULL OR v_user_email <> lower(btrim(v_inv.email)) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'state', 'email_mismatch',
      'code', 'email_mismatch',
      'workspaceName', v_workspace_name,
      'role', v_inv.role,
      'invitedEmail', v_inv.email,
      'currentEmail', v_user_email,
      'expiresAt', v_inv.expires_at
    );
  END IF;

  SELECT count(*)::int INTO v_active_seats
    FROM membership m
   WHERE m.tenant_id = v_inv.tenant_id
     AND m.status = 'ACTIVE';

  IF v_active_seats >= v_seat_limit THEN
    RETURN jsonb_build_object(
      'ok', false,
      'state', 'seat_full',
      'code', 'seat_full',
      'workspaceName', v_workspace_name,
      'role', v_inv.role,
      'invitedEmail', v_inv.email,
      'currentEmail', v_user_email,
      'expiresAt', v_inv.expires_at
    );
  END IF;

  INSERT INTO membership (tenant_id, user_id, role, status)
  VALUES (v_inv.tenant_id, v_user_id, v_inv.role, 'ACTIVE')
  ON CONFLICT (tenant_id, user_id) DO UPDATE
    SET role = EXCLUDED.role,
        status = 'ACTIVE',
        suspended_at = NULL,
        version = COALESCE(membership.version, 1) + 1
  RETURNING id INTO v_membership_id;

  UPDATE member_invite
     SET status = 'ACCEPTED',
         accepted_by = v_user_id
   WHERE id = v_inv.id;

  RETURN jsonb_build_object(
    'ok', true,
    'state', 'memberok',
    'inviteId', v_inv.id,
    'tenantId', v_inv.tenant_id,
    'membershipId', v_membership_id,
    'workspaceName', v_workspace_name,
    'role', v_inv.role,
    'invitedEmail', v_inv.email,
    'expiresAt', v_inv.expires_at
  );
END $$;
RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;
