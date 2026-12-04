-- =====================================================================
-- FIX-M-J5-E：J5-05 的 14 天冷静期改用有来源的上游发布时间
--   * oss_component 新增 version_release_url：该版本在上游项目站点上的发布页（https）
--   * 采用的组件必须带发布页；锁定时间 pinned_at 由应用取数据库 now()
-- =====================================================================
ALTER TABLE oss_component ADD COLUMN version_release_url text;
ALTER TABLE oss_component ADD CONSTRAINT oss_component_release_url_https CHECK (version_release_url IS NULL OR version_release_url ~ '^https://');
COMMENT ON COLUMN oss_component.version_release_url IS 'J5-05：锁定版本在上游项目站点上的发布页（https，含版本号），用来核对 version_released_at 的来源';
