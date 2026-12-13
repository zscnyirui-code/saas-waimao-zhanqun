-- =====================================================================
-- 1012_c6_member_publish_release.sql · C6 成员发起的发布：按 0440 状态机推进（P0-1 修复）
-- 依据：C6-05（质检通过才能上线）、C6-07（版本不可变）；0400（商户不能写 site.status、current_release_id）；
--       0440（新建只能 BUILDING，READY 之前必须挂本版本已通过的质检报告，商户只能新建候选）；
--       0460（版本离开 LIVE 时，同一事务里切走路由与站点的当前版本指针）；R-108（不再读写 site.status）。
--
-- 背景：packages/db-repositories 的 publishApprovedSiteReleaseInDb 以商户角色直接写 READY 与 site.status，
--   在全量迁移的真库上被 0400/0440 正确拒绝（#769 真库记录 §4）。本迁移不放宽任何既有约束、不改已应用迁移，
--   只补一个受控的推进函数：
--   * 商户角色仍然只能新建候选（BUILDING）；候选之后的每一步由本函数以平台角色（属主 app_platform）执行。
--   * 调用者必须是成员会话（app.user_id 有值），在当前租户有 site.publish 写权限，且就是这个候选的发布人。
--   * 只推进引用已批准 site_spec_version 的旧结构候选（新结构由完整发布流水线负责）。
--   * 质检不是商户自报：函数自己检查规格里每一个 {"$fact": "<编号>"} 都是本租户已确认、未过期的事实（C6-02 阻断项），
--     有阻断项就写 FAILED 的报告与条目、版本转 FAILED，不推进任何指针。
--   * 通过时：报告 PASSED → 版本 READY → 原 LIVE 版本 SUPERSEDED → 新版本 LIVE → site.current_release_id 与
--     本站点的 edge_route 指到新版本，全在调用者的同一个事务里。不写 site.status（R-108）。
--   边缘 KV 切换与冒烟检查不在数据库里，由调用方的发布流程负责（本机档位没有 KV）。
-- =====================================================================

CREATE FUNCTION c6_member_publish_release(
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

  -- C6-02 阻断项：引用的事实必须存在于本租户、已确认、未过期
  INSERT INTO qa_finding (tenant_id, report_id, severity, code, message, fix_url, fact_id)
  SELECT v_tenant, qa_report_id, 'BLOCKER', 'unconfirmed_fact',
         '规格引用的事实不存在、未确认或已过期：' || left(refs.ref, 200),
         '/facts', f.id
    FROM (SELECT DISTINCT lower(x #>> '{}') AS ref FROM jsonb_path_query(v_spec, 'strict $.**."$fact"') AS x) refs
    LEFT JOIN fact f ON f.tenant_id = v_tenant AND f.id::text = refs.ref
   WHERE f.id IS NULL OR f.status <> 'CONFIRMED'
      OR (f.valid_until IS NOT NULL AND f.valid_until < app_tenant_today(v_tenant));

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
  'C6-05/C6-07 成员发起的发布：把本人新建的旧结构候选（引用已批准规格）按 0440 状态机推进。自带事实阻断检查；通过则 READY → LIVE 并切换 site.current_release_id 与 edge_route，未通过则版本 FAILED。不写 site.status（R-108）。定义者执行，属主 app_platform，只授 app_user';

-- 先收紧权限再改属主：改属主时 ACL 随之转给新属主（非属主执行的 GRANT/REVOKE 会被静默忽略，见 0955）
REVOKE ALL ON FUNCTION c6_member_publish_release(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION c6_member_publish_release(uuid, text) TO app_user;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION c6_member_publish_release(uuid, text) OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
