-- =====================================================================
-- 1018_c6_fact_qa_location.sql · C6 受控发布将未确认/过期事实阻断项定位到候选页、语言和文档内 RFC 6901 指针（C6-FACT-QA-LOCATION-PG）
-- 依据：C6-02（阻断项：引用了未确认或过期的事实）、C6-04（质检报告定位到具体页面、语言和区块/属性路径）、
--       R-001（valid_until 到期当天起不可对外使用，UTC 日界 app_utc_date(now())）、
--       R-037（SECURITY DEFINER 属主 app_platform，固定 search_path = public, pg_temp）。
--
-- 说明：仅通过追加迁移替换 c6_member_publish_release(uuid, text)，从冻结规格（site_spec_version.spec）中
--       递归提取每个 { "$fact": "..." } 引用所在的同站点页面（page_id）、语言（locale）与文档内
--       RFC 6901 JSON Pointer（~ 转 ~0，/ 转 ~1，与 @platform/core scanFactRefs 一致），按不同引用位置
--       逐条写入当前候选版本新建的 qa_finding；不改历史已出结果报告，不扩任何授权、角色或状态流转顺序。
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

  -- C6-02 / C6-04 阻断项：递归定位同站点候选页、语言与文档内 RFC 6901 JSON Pointer，保留 UTC 到期判定
  WITH RECURSIVE page_entries AS (
    SELECT p.ord AS ord, p.elem AS entry
      FROM jsonb_array_elements(
             CASE WHEN jsonb_typeof(v_spec -> 'pages') = 'array' THEN v_spec -> 'pages' ELSE '[]'::jsonb END
           ) WITH ORDINALITY AS p(elem, ord)
     WHERE jsonb_typeof(p.elem) = 'object'
    UNION ALL
    SELECT 100000 + cp.ord AS ord, cp.elem AS entry
      FROM jsonb_array_elements(
             CASE WHEN jsonb_typeof(v_spec -> 'catalogPages') = 'array' THEN v_spec -> 'catalogPages' ELSE '[]'::jsonb END
           ) WITH ORDINALITY AS cp(elem, ord)
     WHERE jsonb_typeof(cp.elem) = 'object'
  ),
  doc_roots AS (
    -- 1) 多语种包裹形态：{ id, route, document: { locales: { en: PageData, ... } } } 或 { id, route, locales: { ... } }
    SELECT pe.ord AS root_ord,
           pe.entry ->> 'id' AS raw_page_id,
           coalesce(pe.entry ->> 'route', pe.entry ->> 'slug') AS raw_route,
           lk.loc_key AS raw_locale,
           lk.loc_doc AS doc
      FROM page_entries pe
      CROSS JOIN LATERAL jsonb_each(coalesce(pe.entry #> '{document,locales}', pe.entry -> 'locales')) AS lk(loc_key, loc_doc)
     WHERE jsonb_typeof(coalesce(pe.entry #> '{document,locales}', pe.entry -> 'locales')) = 'object'
       AND NOT (pe.entry ? 'locale' AND jsonb_typeof(pe.entry -> 'locale') = 'string')
    UNION ALL
    -- 2) 单语种页面形态：{ id, route, locale, document: PageData }
    SELECT pe.ord AS root_ord,
           pe.entry ->> 'id' AS raw_page_id,
           coalesce(pe.entry ->> 'route', pe.entry ->> 'slug') AS raw_route,
           coalesce(pe.entry ->> 'locale', v_spec ->> 'locale') AS raw_locale,
           pe.entry -> 'document' AS doc
      FROM page_entries pe
     WHERE jsonb_typeof(pe.entry -> 'document') = 'object'
       AND ((pe.entry ? 'locale' AND jsonb_typeof(pe.entry -> 'locale') = 'string')
            OR jsonb_typeof(coalesce(pe.entry #> '{document,locales}', pe.entry -> 'locales')) IS DISTINCT FROM 'object')
    UNION ALL
    -- 3) 扁平页面形态（无 document/locales 包裹）
    SELECT pe.ord AS root_ord,
           pe.entry ->> 'id' AS raw_page_id,
           coalesce(pe.entry ->> 'route', pe.entry ->> 'slug') AS raw_route,
           coalesce(pe.entry ->> 'locale', v_spec ->> 'locale') AS raw_locale,
           pe.entry AS doc
      FROM page_entries pe
     WHERE jsonb_typeof(pe.entry -> 'document') IS DISTINCT FROM 'object'
       AND jsonb_typeof(pe.entry -> 'locales') IS DISTINCT FROM 'object'
    UNION ALL
    -- 4) 规格顶层除 pages / catalogPages 外的附加字段兜底扫描
    SELECT 200000::bigint AS root_ord,
           v_spec ->> 'pageId' AS raw_page_id,
           v_spec ->> 'route' AS raw_route,
           v_spec ->> 'locale' AS raw_locale,
           v_spec - 'pages' - 'catalogPages' AS doc
     WHERE jsonb_typeof(v_spec) = 'object'
  ),
  doc_walk(root_ord, raw_page_id, raw_route, raw_locale, ptr, node, depth) AS (
    SELECT r.root_ord,
           r.raw_page_id,
           r.raw_route,
           r.raw_locale,
           ''::text AS ptr,
           r.doc AS node,
           0 AS depth
      FROM doc_roots r
     WHERE r.doc IS NOT NULL
       AND jsonb_typeof(r.doc) IN ('object', 'array')
    UNION ALL
    SELECT w.root_ord,
           w.raw_page_id,
           w.raw_route,
           w.raw_locale,
           c.next_ptr,
           c.child_node,
           w.depth + 1
      FROM doc_walk w
      CROSS JOIN LATERAL (
        SELECT w.ptr || '/' || replace(replace(kv.k, '~', '~0'), '/', '~1') AS next_ptr,
               kv.v AS child_node
          FROM jsonb_each(CASE WHEN jsonb_typeof(w.node) = 'object' THEN w.node ELSE '{}'::jsonb END) AS kv(k, v)
         WHERE jsonb_typeof(w.node) = 'object'
           AND kv.k <> '$fact'
        UNION ALL
        SELECT w.ptr || '/' || (arr.idx - 1)::text AS next_ptr,
               arr.elem AS child_node
          FROM jsonb_array_elements(CASE WHEN jsonb_typeof(w.node) = 'array' THEN w.node ELSE '[]'::jsonb END) WITH ORDINALITY AS arr(elem, idx)
         WHERE jsonb_typeof(w.node) = 'array'
      ) c
     WHERE w.depth < 64
       AND jsonb_typeof(c.child_node) IN ('object', 'array')
  ),
  raw_refs AS (
    SELECT w.root_ord,
           coalesce(
             CASE
               WHEN w.raw_page_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               THEN (
                 SELECT p.id
                   FROM page p
                  WHERE p.tenant_id = v_tenant
                    AND p.site_id = rel.site_id
                    AND p.id = w.raw_page_id::uuid
               )
             END,
             CASE
               WHEN w.raw_route IS NOT NULL
               THEN (
                 SELECT p.id
                   FROM page p
                  WHERE p.tenant_id = v_tenant
                    AND p.site_id = rel.site_id
                    AND p.route = w.raw_route
                  ORDER BY p.created_at ASC, p.id ASC
                  LIMIT 1
               )
             END
           ) AS page_id,
           CASE WHEN w.raw_locale = ANY (app_site_locales()) THEN w.raw_locale ELSE NULL END AS locale,
           CASE
             WHEN w.ptr = '' THEN NULL
             WHEN char_length(w.ptr) <= 600 THEN w.ptr
             ELSE left(w.ptr, 600)
           END AS pointer,
           lower(coalesce(w.node ->> '$fact', (w.node -> '$fact') #>> '{}')) AS ref
      FROM doc_walk w
     WHERE jsonb_typeof(w.node) = 'object'
       AND w.node ? '$fact'
  ),
  located_refs AS (
    SELECT page_id,
           locale,
           pointer,
           ref,
           min(root_ord) AS first_ord
      FROM raw_refs
     WHERE ref IS NOT NULL
     GROUP BY page_id, locale, pointer, ref
  )
  INSERT INTO qa_finding (tenant_id, report_id, severity, code, page_id, locale, pointer, message, fix_url, fact_id)
  SELECT v_tenant,
         qa_report_id,
         'BLOCKER',
         'unconfirmed_fact',
         lr.page_id,
         lr.locale,
         lr.pointer,
         '规格引用的事实不存在、未确认或已过期：' || left(lr.ref, 200),
         '/facts',
         f.id
    FROM located_refs lr
    LEFT JOIN fact f
      ON f.tenant_id = v_tenant
     AND lr.ref ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     AND f.id = lr.ref::uuid
   WHERE f.id IS NULL
      OR f.status <> 'CONFIRMED'
      OR (f.valid_until IS NOT NULL AND f.valid_until <= app_utc_date(now()))
   ORDER BY lr.first_ord ASC, lr.locale ASC NULLS LAST, lr.pointer ASC NULLS LAST, lr.ref ASC;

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
  'C6-02/C6-04/C6-05/C6-07 成员发起的发布：把本人新建的旧结构候选（引用已批准规格）按 0440 状态机推进。递归提取同站点候选页、语言与文档内 RFC 6901 JSON Pointer 位置写入 qa_finding，自带事实阻断检查（UTC valid_until 当天起不可用）；通过则 READY → LIVE 并切换 site.current_release_id 与 edge_route，未通过则版本 FAILED。不写 site.status（R-108）。定义者执行，属主 app_platform，只授 app_user';

RESET ROLE;
REVOKE CREATE ON SCHEMA public FROM app_platform;
