-- A7-01 / I7-01：官网公开帮助中心。已发布的帮助文章（GUIDE）对访客可读；草稿、撤回、归档与后台更新日志（CHANGELOG）不返回。
-- 官网只有 app_auth，且该表对它没有任何授权，所以经只读 SECURITY DEFINER 函数取。
CREATE FUNCTION a7_public_help_articles(p_locale text, p_slug text DEFAULT NULL)
RETURNS TABLE (slug text, title text, body_md text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT a.slug, a.title, a.body_md
    FROM help_article a
   WHERE a.kind = 'GUIDE' AND a.status = 'PUBLISHED' AND a.published_at <= now()
     AND a.locale = p_locale AND (p_slug IS NULL OR a.slug = p_slug)
   ORDER BY a.published_at DESC, a.slug COLLATE "C"
   LIMIT 100
$$;

REVOKE ALL ON FUNCTION a7_public_help_articles(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION a7_public_help_articles(text, text) TO app_auth;
GRANT CREATE ON SCHEMA public TO app_platform;
ALTER FUNCTION a7_public_help_articles(text, text) OWNER TO app_platform;
REVOKE CREATE ON SCHEMA public FROM app_platform;
