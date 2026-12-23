-- 1065_a1_signup_legal_rpcs.sql
-- Track 6 P0: 为 app_auth 提供最小权限 SECURITY DEFINER 法务版本读取与签署登记 RPC（不扩大表级权限）。
-- 1) a1_list_effective_public_legal_versions(): 只读返回 TERMS/PRIVACY/AUP/DPA 当前已生效版本
-- 2) a1_record_signup_legal_acceptance(...): 校验有效版本与成员归属后登记 legal_acceptance

CREATE OR REPLACE FUNCTION a1_list_effective_public_legal_versions()
RETURNS TABLE (
  doc_type     text,
  version      text,
  effective_at timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT DISTINCT ON (ldv.doc_type)
         ldv.doc_type,
         ldv.version,
         ldv.effective_at
    FROM legal_document_version ldv
   WHERE ldv.doc_type IN ('TERMS', 'PRIVACY', 'AUP', 'DPA')
     AND ldv.effective_at <= now()
   ORDER BY ldv.doc_type, ldv.effective_at DESC, ldv.created_at DESC;
$$;

COMMENT ON FUNCTION a1_list_effective_public_legal_versions() IS
  'Track 6 P0: app_auth 最小权限只读 RPC，仅返回 TERMS/PRIVACY/AUP/DPA 当前已生效的公开法务版本（不授予表级 SELECT）';

REVOKE ALL ON FUNCTION a1_list_effective_public_legal_versions() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION a1_list_effective_public_legal_versions() TO app_auth;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION a1_list_effective_public_legal_versions() OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;

CREATE OR REPLACE FUNCTION a1_record_signup_legal_acceptance(
  p_tenant_id   uuid,
  p_user_id     uuid,
  p_doc_type    text,
  p_doc_version text,
  p_ip          inet DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_doc_type NOT IN ('TERMS', 'PRIVACY', 'AUP', 'DPA') THEN
    RAISE EXCEPTION 'unsupported signup legal doc_type: %', p_doc_type USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM legal_document_version ldv
     WHERE ldv.doc_type = p_doc_type
       AND ldv.version = p_doc_version
       AND ldv.effective_at <= now()
  ) THEN
    RAISE EXCEPTION 'legal document version is not effective: % %', p_doc_type, p_doc_version USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM membership m
     WHERE m.tenant_id = p_tenant_id
       AND m.user_id = p_user_id
       AND m.status = 'ACTIVE'
  ) THEN
    RAISE EXCEPTION 'active membership required to record legal acceptance' USING ERRCODE = '42501';
  END IF;

  INSERT INTO legal_acceptance (tenant_id, doc_type, doc_version, accepted_by, ip)
  VALUES (p_tenant_id, p_doc_type, p_doc_version, p_user_id, p_ip)
  ON CONFLICT (tenant_id, doc_type, doc_version) DO NOTHING;
END $$;

COMMENT ON FUNCTION a1_record_signup_legal_acceptance(uuid, uuid, text, text, inet) IS
  'Track 6 P0: app_auth 最小权限 RPC，仅在版本已生效且用户为该租户 ACTIVE 成员时写入 legal_acceptance（不授予表级 INSERT）';

REVOKE ALL ON FUNCTION a1_record_signup_legal_acceptance(uuid, uuid, text, text, inet) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION a1_record_signup_legal_acceptance(uuid, uuid, text, text, inet) TO app_auth;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION a1_record_signup_legal_acceptance(uuid, uuid, text, text, inet) OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
