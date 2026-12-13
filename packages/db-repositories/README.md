# @platform/db-repositories

## C6：站点发布入口

`PgDatabaseRepositories.publishApprovedSiteReleaseInDb` **已废弃**。工厂仍返回这个方法，签名不变，仅兼容 [0001–0006 基线测试](tests/db-repositories.test.ts)。应用和工作进程不得调用它；完整迁移的 PostgreSQL 不支持这条发布路径。

- **本地静态发布**：[compileAndPublishTenantSite](../local-server/src/site-publisher.ts) 编译静态站点，调用 `siteEngine.publishStaticRelease` 保存快照，再更新边缘 KV 路由。这不是 PostgreSQL 的发布事务，也不是旧方法的等价替换。
- **完整迁移**：[0400](../db/migrations/0400_c1_site.sql) 不允许商户角色写站点上线状态和当前版本指针。[0440](../db/migrations/0440_c6_release_qa.sql) 要求新版本从 `BUILDING` 开始，绑定同租户、同版本且已通过的质检报告才能进入 `READY`。旧方法直接写 `READY`，不能用于这套流程。

按 [C6 发布规范](../../docs/spec/modules/C6-发布-版本与自动质检.md) 和 [R-106、R-108](../../docs/spec/rulings.md)，由有发布权限的成员发起，冻结草稿、生成候选、质检、渲染并上传。切换 KV、清缓存并通过冒烟检查后，平台流程才在同一事务里将原上线版本标为 `SUPERSEDED`、新版本从 `READY` 转为 `LIVE`，同步 `edge_route` 和 `site.current_release_id`。冒烟失败则切回并告警，不推进库中指针。站点可用状态以 `tenant.site_status` 为准，不再读写 `site.status`。

[#769 真库验证记录](../../docs/engineering/evidence/launch-real-pg-e2e-2026-12-13.md) §4 说明了旧入口被拒绝的原因。报告中成功的是独立测试流程，不是这项旧方法，也不是可供应用调用的生产发布接口。本包目前没有支持完整流程的替代方法。
