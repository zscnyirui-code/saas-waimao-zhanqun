-- =====================================================================
-- 1013_c6_publish_fact_expiry_utc.sql · C6 发布质检与编辑器共用 UTC 事实到期规则（C6-PUBLISH-FACT-EXPIRY-UTC）
-- 依据：C6-02（阻断项：引用了未确认或过期的事实）、R-001（valid_until 到期当天起不可对外使用）、
--       #206（编辑器按 UTC 日界 valid_until > (now() AT TIME ZONE 'UTC')::date 判定可用）、
--       R-037（SECURITY DEFINER 属主 app_platform，固定 search_path = public, pg_temp）。
--
-- 说明：仅通过追加迁移替换 c6_member_publish_release(uuid, text) 中事实到期的判定条件为
--   f.valid_until <= app_utc_date(now())（UTC 的 valid_until 当天起即阻断），
--   不修改已应用的 1012_c6_member_publish_release.sql，不扩任何授权、角色、search_path、
--   调用范围、审计或发布状态流转顺序。
-- =====================================================================

GRANT CREATE ON SCHEMA public TO app_platform;
SET LOCAL ROLE app_platform;

CREATE OR REPLACE FUNCTION c6_member_publish_release(
  p_release_id uuid,
  p_checker_version text,
  OUT release_status text,
  OUT qa_report_id uuid,
  OUT qa_status text,
  OUT blocking_count int,
  OUT superseded_release_id uuid
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid := app_tenant_id();
  v_user   uuid := app_user_id();
  rel      record;
  v_spec   jsonb;
BEGIN
  IF v_tenant IS NULL OR v_user IS NULL THEN
    RAISE EXCEPTION '只有成员会话能发起发布' USING ERRCODE = '42501';
  END IF;
  IF NOT app_member_can(v_tenant, 'site.publish', 'write') THEN
    RAISE EXCEPTION '当前成员没有发布站点的权限（site.publish）' USING ERRCODE = '42501';
  END IF;
  IF p_checker_version IS NULL OR char_length(p_checker_version) NOT BETWEEN 1 AND 80 THEN
    RAISE EXCEPTION '质检规则版本必须是 1 到 80 个字符' USING ERRCODE = '22023';
  END IF;

  SELECT r.id, r.site_id, r.status, r.spec_version_id, r.published_by, r.publish_mode
    INTO rel
    FROM site_release r
   WHERE r.id = p_release_id AND r.tenant_id = v_tenant
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '当前租户没有这个发布版本' USING ERRCODE = 'P0002';
  END IF;
  IF rel.status <> 'BUILDING' THEN
    RAISE EXCEPTION '发布版本已是 %，只能推进候选（BUILDING）', rel.status USING ERRCODE = '55000';
  END IF;
  IF rel.published_by IS DISTINCT FROM v_user OR rel.publish_mode <> 'MANUAL' THEN
    RAISE EXCEPTION '只能推进自己人工发起的候选版本' USING ERRCODE = '42501';
  END IF;
  IF rel.spec_version_id IS NULL THEN
    RAISE EXCEPTION '新结构的发布由完整发布流水线负责，本函数只推进引用已批准规格的候选' USING ERRCODE = '55000';
  END IF;

  SELECT v.spec INTO v_spec
    FROM site_spec_version v
   WHERE v.id = rel.spec_version_id AND v.tenant_id = v_tenant AND v.site_id = rel.site_id AND v.status = 'APPROVED';
  IF NOT FOUND THEN
    RAISE EXCEPTION '候选版本引用的规格不存在或未批准' USING ERRCODE = '55000';
  END IF;

  INSERT INTO qa_report (tenant_id, release_id, checker_version)
  VALUES (v_tenant, rel.id, p_checker_version)
  RETURNING id INTO qa_report_id;

  -- C6-02 阻断项：引用的事实必须存在于本租户、已确认、且未到 UTC valid_until 当天（与编辑器及 isFactUsable 一致）
  INSERT INTO qa_finding (tenant_id, report_id, severity, code, message, fix_url, fact_id)
  SELECT v_tenant, qa_report_id, 'BLOCKER', 'unconfirmed_fact',
         '规格引用的事实不存在、未确认或已过期：' || left(refs.ref, 200),
         '/facts', f.id
    FROM (SELECT DISTINCT lower(x #>> '{}') AS ref FROM jsonb_path_query(v_spec, 'strict $.**."$fact"') AS x) refs
    LEFT JOIN fact f ON f.tenant_id = v_tenant AND f.id::text = refs.ref
   WHERE f.id IS NULL OR f.status <> 'CONFIRMED'
      OR (f.valid_until IS NOT NULL AND f.valid_until <= app_utc_date(now()));

  UPDATE qa_report q
     SET status = CASE WHEN EXISTS (SELECT 1 FROM qa_finding x WHERE x.report_id = q.id AND x.severity = 'BLOCKER')
                       THEN 'FAILED' ELSE 'PASSED' END,
         finished_at = clock_timestamp()
   WHERE q.id = qa_report_id
  RETURNING q.status, q.blocking_count INTO qa_status, blocking_count;

  IF qa_status <> 'PASSED' THEN
    UPDATE site_release SET status = 'FAILED', qa_report_id = c6_member_publish_release.qa_report_id WHERE id = rel.id;
    release_status := 'FAILED';
    RETURN;
  END IF;

  UPDATE site_release SET status = 'READY', qa_report_id = c6_member_publish_release.qa_report_id WHERE id = rel.id;

  SELECT r.id INTO superseded_release_id
    FROM site_release r
   WHERE r.tenant_id = v_tenant AND r.site_id = rel.site_id AND r.status = 'LIVE'
   FOR UPDATE;
  IF superseded_release_id IS NOT NULL THEN
    UPDATE site_release SET status = 'SUPERSEDED' WHERE id = superseded_release_id;
  END IF;

  UPDATE site_release SET status = 'LIVE', published_at = now() WHERE id = rel.id;
  UPDATE site SET current_release_id = rel.id WHERE id = rel.site_id AND tenant_id = v_tenant;
  UPDATE edge_route SET release_id = rel.id, updated_at = now() WHERE tenant_id = v_tenant AND site_id = rel.site_id;

  release_status := 'LIVE';
END $$;

COMMENT ON FUNCTION c6_member_publish_release(uuid, text) IS
  'C6-05/C6-07 成员发起的发布：把本人新建的旧结构候选（引用已批准规格）按 0440 状态机推进。自带事实阻断检查（UTC valid_until 当天起不可用，与编辑器一致）；通过则 READY → LIVE 并切换 site.current_release_id 与 edge_route，未通过则版本 FAILED。不写 site.status（R-108）。定义者执行，属主 app_platform，只授 app_user';

RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;
