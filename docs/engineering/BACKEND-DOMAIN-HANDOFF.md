# 纯后端领域内核与数据库/前后端交接蓝图（BACKEND-DOMAIN-HANDOFF）

- 编制：`--actor gemini`（2026-11-27，2026-11-28 补充真实度校准说明）
- 关联文档：[2026-11-28 全量 596 功能点逐条源码复核报告](FP-AUDIT-2026-11-28.md) · [多模型协作规程](MULTI-MODEL-COLLAB.md) · [FRZ-04 数据库审计与 41 条裁定](FRZ04-AUDIT-AND-DECISIONS.md) · [技术架构](../ARCHITECTURE.md) · [接口契约](../API.md)
- 目标：供后续接管 `FRZ-04`（真库迁移合拢）、`FRZ-09`（`apps/admin` 等前端界面）及各 `M-*` 模块收口的 Claude / Codex / Gemini 会话**零口头提示直接复用**。

> [!WARNING]
> **2026-11-28 真实完成度重要校准（必读）：**
> 下表所列 25 批工作区包提供的是**纯后端规则内核、无头状态机、静态站点编译器与本地沙盒适配器底座**（全仓产品真实完成度约 **28.5%–32.6%**，详见 [FP-AUDIT-2026-11-28.md](FP-AUDIT-2026-11-28.md)）：
> 1. **大部分有状态业务包当前使用内存 `Map` 存储**（393 个有状态功能点仅 28 个经 `@platform/db-repositories` 落 SQL 表，其余待 `FRZ-04` 合拢后接入真库仓储）；
> 2. **商户后台与运营台前端界面尚未开发**（`apps/admin` 仅健康检查与路由空壳，345 个界面需求待 `FRZ-09` 与各模块落地）；
> 3. **九大自托管容器与外部云服务均为本地沙盒替身**（受 `B-004..B-011` 阻塞，零真实外部连接）；
> 4. **`B3` 企业档案、`B4` 产品目录大部、`B5` 媒体转码、`C2` AI 建站规划器、`A6` 通知中心、`D3` AI 回复、`F4` 图文视频合成、`G1-G4` 漏斗周报仍有大量子功能点未写**，切勿将“包已存在”误判为“对应 `M-*` 模块已 100% 完成”。

---

## 一、只读红线遵守核验

本轮纯后端连续开发（`PKG-01` 至 `PKG-25`）严格遵守项目红线：
1. **未触碰前端与持锁目录**：`apps/admin`、`apps/www`、`apps/ops`、`packages/blocks`、`packages/db/migrations/*`、`packages/core/src/*`、`packages/sitespec/src/*` 及历史归档目录（`claude/`、`gpt/`、`gemini/`、`Claude outputs/`、`docs/spec/`）保持零改动；
2. **未抢占 `lead-f2fa22a5` 持锁任务**：`ENG-01`、`ENG-05`、`FRZ-03`、`FRZ-08` 原锁完整保留；
3. **100% 遵循 `J2-03` 测试先行与防篡改锁**：全部 25 批纯后端与底座包均由独立测试子代理先写验收测试，通过 `node tools/eng/collab.mjs lock-tests` 锁定 28 份 SHA-256 指纹于 `.eng/test-locks/locks-*-tests.json`（2026-11-28 起入库；此前放在被忽略的 .eng/runtime/），再由独立实现子代理编码并通过 `verify-tests` 校验零篡改。

---

## 二、全平台 25 批纯后端与联调包对 60 模块 / SQL 迁移段映射总表

所有业务模块在应用层均已收敛至统一装配入口 [`@platform/orchestration`](../../packages/orchestration/src/index.ts) 的 `createPlatformBackendRuntime()`，前端 `tRPC` 或 `Hono REST` 路由只需注入会话解析出的 `TenantContext` 即可调用，无需重写业务状态机、并发锁或安全闸门。

| 批次 | 工作区包 | 导出工厂函数 | 覆盖业务模块（V4.4） | 对应 `packages/db/migrations/` 段 | TDD 锁文件 |
|---|---|---|---|---|---|
| 基座 | [`packages/core`](../../packages/core/src/index.ts) | 纯函数与共享契约（已冻结） | 共用规范：6 角色权限矩阵、12 状态机、整数金额、事实引用、领域事件 | `0001..0006`（及待合入 `0007`） | 基线 |
| 基座 | [`packages/sitespec`](../../packages/sitespec/src/index.ts) | 站点 Schema 与补丁校验（已冻结） | `C1` 站点配置与首批 16 区块 | `0400_c1_site_spec.sql` | 基线 |
| `PKG-01` | [`packages/industry-packs`](../../packages/industry-packs/src/index.ts) | `createDefaultIndustryRegistry` | `B6` 灯饰（6 细分）与小家电（4 细分）行业包、导购与禁用词扫描 | `0310_b6_industry_pack.sql` | `locks-industry-packs-tests.json` |
| `PKG-01` | [`packages/guards`](../../packages/guards/src/index.ts) | `evaluateSocialPublishGates`、`runSiteReleaseQa`、`detectPromptInjection` | `H5` 安全护栏、`F3` 七道社媒程序闸门、`C6` 整站发布自动质检 | `0240_h5`、`0420_c6`、`0720_f3` | `locks-guards-tests.json` |
| `PKG-02`/`06` | [`packages/ai-gateway`](../../packages/ai-gateway/src/index.ts) | `createModelGateway`、`createPromptEvalRegistry`、`createKnowledgeRetrievalEngine` | `H1` 五硬规则路由/双向 PII 脱敏/计量、`H3` 提示词评估防泄漏与 96 例注入集、`H4` 事实优先多租户混合检索 | `0200_h1`、`0220_h3`、`0230_h4` | `locks-ai-gateway-tests.json`、`locks-ai-gateway-h3h4-tests.json` |
| `PKG-02` | [`packages/workflows`](../../packages/workflows/src/index.ts) | `createWorkflowEngine`、`createAutopilotGuard` | `H2` 幂等工作流/断点续跑/逆序补偿/公平并发、`H6` 常设授权与一键急停 | `0210_h2`、`0250_h6` | `locks-workflows-tests.json` |
| `PKG-03`/`05` | [`packages/adapters`](../../packages/adapters/src/index.ts) | `createAdapterSuite`、`createBuiltinWalletLedger` | `FRZ-06`/`J5` 9 外部系统适配器与 `production` 防呆、`A5`/`I4` 预付钱包、50 并发余额闸、五币种汇率与每日对账 | `0140_a5_wallet.sql`、`0910_i4_metering.sql` | `locks-adapters-tests.json`、`locks-wallet-ledger-tests.json` |
| `PKG-04` | [`packages/tenancy`](../../packages/tenancy/src/index.ts) | `createTenancyService` | `A1` 注册/OTP 频控/步进验证、`A2` 成员/所有权 24h 转让/支持代入、`A4` 首充后 KYB 与 T0-T3 分级、`CH-5` 九系统级联清除 | `0100`、`0105`、`0110`、`0130` | `locks-tenancy-tests.json` |
| `PKG-07` | [`apps/parser`](../../apps/parser/src/index.ts) | `createIntakeParserEngine` | `B1` 魔数/防炸弹/SVG 脚本拦截、OOXML/PDF 脱宏、无外网进程内解析、表格智能映射与五源候选导入 | `0300_b1_intake.sql` | `locks-parser-tests.json` |
| `PKG-08` | [`packages/catalog-facts`](../../packages/catalog-facts/src/index.ts) | `createCatalogFactsService` | `B2` 事实账本人类确认铁律、`B3` 企业证书与到期自动撤下、`B4` 产品 PIM、`B5` 素材水印门禁、`B7` 术语锁与翻译记忆 | `0305`、`0320`、`0330`、`0340`、`0350` | `locks-catalog-facts-tests.json` |
| `PKG-09` | [`packages/site-engine`](../../packages/site-engine/src/index.ts) | `createSiteEngine` | `C2`/`C4` 受限对话补丁改站、`C5` 过期译文追踪、`C7` 边缘静态服务与 Cookie 隔离、`C8` 防仿冒子域/TXT 自定义域/孤儿清扫、`C9`/`C10` JSON-LD 与 robots | `0410`、`0430`、`0440`、`0450`、`0460` | `locks-site-engine-tests.json` |
| `PKG-10` | [`packages/crm-inquiries`](../../packages/crm-inquiries/src/index.ts) | `createCrmInquiriesService` | `A6` 欠费免费邮件保底通知、`D1` 询盘反垃圾/去重合并/零完整 IP/探针隐身、`D2` 收件箱分配与 2FA 导出、`D3` 事实回复草稿、`D4` 客户、`D5` 欧盟 AI 法披露客服 | `0146`、`0154`、`0500`~`0530` | `locks-crm-inquiries-tests.json` |
| `PKG-11` | [`packages/trade-payments`](../../packages/trade-payments/src/index.ts) | `createTradePaymentsService` | `E1` 报价单强制人工批准与防篡改二维码、`E2` 改收款户 24h 冷静期、`E3` 里程碑托管收款/10 次重放幂等/乱序不倒退/小时级对账、`E4` 零抽佣流水与 2FA 退款 | `0600`~`0630` | `locks-trade-payments-tests.json` |
| `PKG-12` | [`packages/growth-ops`](../../packages/growth-ops/src/index.ts) | `createGrowthOpsService` | `F1`/`F2`/`F4` 社媒连接/周计划/C2PA 门禁、`G1..G4` 无 Cookie 统计与归因周报、`I1..I3`/`I5`/`I6` SHA-256 哈希链审计、跨租户工单强制审计、恶意租户紧急冻结、GDPR 工单与 5 分钟探针 SLO | `0700`、`0710`、`0730`、`0800`~`0820`、`0900`~`0940` | `locks-growth-ops-tests.json` |
| `PKG-13` | [`packages/orchestration`](../../packages/orchestration/src/index.ts) | `createPlatformBackendRuntime` | `A3` 11 步开通向导/所有权声明/最低就绪/水印禁发/最多 2 次提醒、`A7` 四项一键诊断与零写副作用帮助问答、`H7` 经营助手 RBAC 继承/确认卡/100 句意图路由及 `CH-1..CH-7` 七条主链路端到端编排 | `0120_a3`、`0140_a7`、`0205_h7` | `locks-orchestration-tests.json` |
| `PKG-14` | [`apps/storefront-worker`](../../apps/storefront-worker/src/index.ts) | `createStorefrontWorker` | `C7`/`D1`/`D5`/`G1`/`E1`/`E3` 买家边缘 Fetch Worker、同域 `/_api/*` REST 网关与 `POST /webhooks/payment` 验签幂等入口 | 对接 `site_release`、`inquiry`、`payment_event` | `locks-storefront-worker-tests.json` |
| `PKG-15` | [`packages/api-server`](../../packages/api-server/src/index.ts) | `createPlatformApiServer` | 商户后台与运营台过程路由器、零裸接口权限声明、会话租户强绑定（剥离伪造 `tenantId`）、`VIEWER` 脱敏与 24 错误码 HTTP 映射 | 全域后台与运营接口入口 | `locks-api-server-tests.json` |
| `PKG-16` | [`apps/renderer`](../../apps/renderer/src/index.ts) | `createStaticSiteRenderer` | `C1` 完整 40+ 外贸 B2B 区块扩展注册表、行业各 3 套差异化主题（WCAG 2.2 AA）、`C7` 服务端确定性静态快照/离线搜索索引编译与 CWV 性能预算审计 | `0400_c1`、`0420_c6`、`0440_c7` | `locks-renderer-tests.json` |
| `PKG-17` | [`packages/oss-governance`](../../packages/oss-governance/src/index.ts)、[`infra/selfhosted`](../../infra/selfhosted/selfhosted-stack.json) | `createOssGovernanceEngine` | `J5`/`FRZ-07` 九个有状态自托管系统 `@sha256` 摘要锁定编排、14 天冷静期、排除 `enterprise`、出网白名单、密钥隔离审计与 CycloneDX 1.5 SBOM 生成 | `0145_j5_oss_tenancy.sql` | `locks-oss-governance-tests.json` |
| `PKG-18` | [`packages/db-repositories`](../../packages/db-repositories/src/index.ts) | `createPgDatabaseRepositories` | 基于 `@platform/db`（`pglite` + `bridge` 双驱动与 RLS `0001..0006`）的真实 SQL 仓储：租户建档、事实账本与引用、站点唯一 `LIVE` 发布、询盘幂等与只增不改 `audit_log` | `0001..0006` 真库实测通过 | `locks-db-repositories-tests.json` |
| `PKG-19` | [`packages/scheduler`](../../packages/scheduler/src/index.ts) | `createPlatformScheduler` | 八大后台定时巡检守护引擎：分布式租约互斥锁、单任务故障死信隔离及证书/域名/冷静期/对账/探针/留存/流失提醒/日终摘要巡检 | 对接全域定时批处理 | `locks-scheduler-tests.json` |
| `PKG-20` | [`packages/webhooks-and-channels`](../../packages/webhooks-and-channels/src/index.ts) | `createWebhooksAndChannelsHub` | `R-057` 零明文 SHA-256 脱敏 `suppression_list` 墓碑守卫、发信投诉率熔断、社媒回执验签幂等与入站会话防注入包裹 | `0154`、`0500`、`0720`、`0930` | `locks-webhooks-and-channels-tests.json` |
| `PKG-21` | [`packages/launch-readiness`](../../packages/launch-readiness/src/index.ts)、[`launch-check.mjs`](../../tools/accept/launch-check.mjs) | `createLaunchReadinessRunner` | 方案 V4.4 §8.4 上线前九项检查一键实测引擎（`pnpm launch:check`）与 20 家合成种子商户（灯饰 10 + 小家电 10）全链路评估 | 全平台上线门禁 | `locks-launch-readiness-tests.json` |
| `PKG-22` | [`packages/editor-engine`](../../packages/editor-engine/src/index.ts) | `createVisualEditorEngine` | `C3` 无头可视化编辑器状态机（`C3-01..15`：排他编辑锁、事实绑定防直改与解绑扫描、AI 图禁入实拍位、撤销重做、7 天预览、`R-112` 一键作废与 `R-111` 禁删已发布页） | `0410_c3_page.sql`、`0400_c1_site.sql` | `locks-editor-engine-tests.json` |
| `PKG-23` | [`packages/marketing-funnel`](../../packages/marketing-funnel/src/index.ts) | `createPlatformMarketingFunnelService` | `I7` 官网中英双语自举 `SiteSpec` 编译与 CWV/质检核验（`I7-01..03`）、`I7-04` 四阶段注册获客漏斗及步进验证 SHA-256 租户导出包 | `0800_g1`、`0946_i7`（待合入） | `locks-marketing-funnel-tests.json` |
| `PKG-24` | [`packages/migration-auditor`](../../packages/migration-auditor/src/index.ts) | `createMigrationAuditor` | `FRZ-04` 64 份 SQL 迁移脚本只读静态词法审计器（205 张表登记核对、`SECURITY DEFINER` 搜索路径、只增不改权限、跨段外键拦截与 9 项前置就绪度报告） | 只读扫描 `0001..0940` | `locks-migration-auditor-tests.json` |
| `PKG-25` | [`packages/local-server`](../../packages/local-server/src/index.ts) | `createLocalPlatformCluster` | 零端口多主机 Web Fetch 全栈联调集群（统一承载 `admin` / `ops` / `www` / `webhooks` / 买家边缘站，贯通编辑器改站、一键编译发布、询盘、回调、定时调度与紧急冻结） | 全栈零端口 HTTP 集成闭环 | `locks-local-server-tests.json` |

---

## 三、后续 Claude / Codex 接手时的推荐动作

1. **挂载前端与 HTTP 路由（`FRZ-09`）**：
   - `apps/admin`（商户后台）：经 tRPC context 构造 `TenantContext`，直接调用 `runtime.tenancy`、`runtime.orchestration`、`runtime.catalogFacts`、`runtime.crmInquiries`、`runtime.tradePayments`、`runtime.growthOps`；UI 组件编写前先执行 `node tools/dev/mwg.mjs search` 查阅本地 `modern-web-guidance`。
   - `apps/storefront-worker`（买家端）：将静态路由交由 `runtime.siteEngine.handleStorefrontRequest`，将 `/_api/inquiry`、`/ _api/pageview`、`/_api/chat` 分别交由 `runtime.crmInquiries.submitInquiry`、`runtime.growthOps.recordStorefrontVisit`、`runtime.crmInquiries.handleStorefrontChatTurn`。
   - `apps/ops`（运营台）：挂载 `runtime.tenancy.reviewKybCaseByStaff`、`runtime.growthOps.executeStaffCrossTenantAction`、`runtime.growthOps.emergencyFreezeTenant` 与 `runtime.growthOps.auditLedger.verifyChainIntegrity`。
2. **合拢数据库迁移（`FRZ-04`）**：
   - 所有者已确认 41 条复核项全部按默认值执行；合拢 `0007` 与 `0945..0970` 后，将各包内存 Store 切换为经 `@platform/db` 的 `asTenant` / `asPublic` / `asPlatform` 仓储实现，既有领域测试与 `locks-*-tests.json` 可直接复用回归。
