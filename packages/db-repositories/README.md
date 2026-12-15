# @platform/db-repositories

## C6：站点发布入口

`PgDatabaseRepositories.publishSiteReleaseInDb` 是当前推荐的 PostgreSQL 发布入口；旧名 `PgDatabaseRepositories.publishApprovedSiteReleaseInDb` **已废弃**，工厂仍返回这个方法且签名不变，仅为兼容 [0001–0006 基线测试](tests/db-repositories.test.ts) 保留，应用和工作进程不得调用旧名。

- **本地静态发布**：[compileAndPublishTenantSite](../local-server/src/site-publisher.ts) 编译静态站点，调用 `siteEngine.publishStaticRelease` 保存快照，再更新边缘 KV 路由。这不是 PostgreSQL 的发布事务，也不是数据库发布方法的等价替换。
- **完整迁移与受控推进**：[0400](../db/migrations/0400_c1_site.sql) 不允许商户角色写站点上线状态和当前版本指针；[0440](../db/migrations/0440_c6_release_qa.sql) 要求新版本从 `BUILDING` 开始，绑定同租户、同版本且已通过的质检报告才能进入 `READY`。在包含 [1012](../db/migrations/1012_c6_member_publish_release.sql) 的全量迁移 PostgreSQL 上，`publishSiteReleaseInDb` 先校验快照前缀 `releases/<租户>/<段>/`，以成员身份创建 `BUILDING` 候选，再调用 `c6_member_publish_release`（属主 `app_platform`，只授 `app_user`）执行事实质检并推进状态机：未通过则保留 `FAILED` 报告与版本；通过则 `READY → LIVE`，将原线上版本标为 `SUPERSEDED` 并同步 `site.current_release_id` 与 `edge_route`，不读写 `site.status`（R-108）。

按 [C6 发布规范](../../docs/spec/modules/C6-发布-版本与自动质检.md) 和 [R-106、R-108](../../docs/spec/rulings.md)，由有发布权限的成员发起，冻结草稿、生成候选、质检、渲染并上传。切换 KV、清缓存并通过冒烟检查后，平台流程才在同一事务里完成上线指针切换；冒烟失败则切回并告警。站点可用状态以 `tenant.site_status` 为准，不再读写 `site.status`。

[#769 真库验证记录](../../docs/engineering/evidence/launch-real-pg-e2e-2026-12-13.md) §4 说明了旧逻辑直接写 `READY` 与 `site.status` 在全量 PostgreSQL 上被拒绝的原因；`1012` 迁移与 `publishSiteReleaseInDb` 在不放宽 `0400`/`0440` 的前提下补齐了受控的数据库推进通道。
