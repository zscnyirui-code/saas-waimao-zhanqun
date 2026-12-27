# 接口

本文件记录**已经存在**的接口面，以及按方案定下、尚未实现的接口形态。对外接口一旦实现，就在这里写出路径、入参、出参、错误码；没写在这里的不算已有。

## 1. 三种接口，各有分工（方案 §4.2）

| 接口 | 谁调用 | 形式 | 状态 |
|---|---|---|---|
| 后台内部接口 | 商户后台、运营台的前端 | 类型安全的远程过程调用（`@platform/api-server` `handleAdminFetch` / `handleOpsFetch`） | 纯后端过程路由器与 16 个核心过程已实现（`PKG-15`）；Next.js 前端挂载随 `FRZ-09` |
| 买家端接口 | 买家站点上的表单、统计、聊天窗，同域的 `/_api/*` | REST / Web Fetch（`@platform/storefront-worker`） | 已实现（`POST /_api/inquiry`、`POST /_api/pageview`、`POST /_api/chat`、`GET /_api/quote/:token`、`GET /_api/invoice-verify/:token`、`GET /_api/health`） |
| 回调接口 | 支付机构、社媒聚合商、邮件服务、会话中枢，`api.<品牌域>` | REST / Web Fetch（`@platform/storefront-worker` + `@platform/webhooks-and-channels`） | 已实现支付回调 `POST /webhooks/payment`、邮件退信/投诉与 `R-057` 脱敏压制守卫、社媒聚合商效果回流及多渠道入站消息验签幂等与防注入包裹 |

模块之间不走网络：同一个进程里经 `packages/core` 导出的类型和函数调用（下面第 2 节）。

### 后台健康检查

商户后台已有 `GET /api/health`，用于开发预览的数据库连通性检查。它无需登录，无请求参数。探测成功返回 HTTP 200，正文含 `ok: true`、`db: "ok"`、当前连接的登录身份、角色、可用角色列表和运行档位（`login`、`role`、`roles`、`profile`）。数据库探测或连接身份校验抛错时返回 HTTP 503 和 `{"ok":false,"db":"down"}`。实现见 [后台健康检查处理器](../apps/admin/src/app/api/health/route.ts)。

### 商户企业档案：读取已确认的企业数字（B3-01）

`GET /api/company/numeric-facts` 不接受租户或企业编号，仅按当前商户会话读取。返回的 `numericFacts` 对象只包含有已确认、未过期数值事实的键：`founded_year`、`employee_count`、`factory_area_sqm`、`production_lines`、`annual_capacity`。有效期截至当天（UTC）的事实不再返回。缺少数据时省略键，零值保留，例如 `{"numericFacts":{"employee_count":{"t":"number","n":0}}}`。数值附带已保存的单位时返回 `unit`，不推测单位。

需要当前租户成员的 `fact.manage` 读权限。无会话返回 401，无权限返回 403，服务不可用返回 503。所有响应禁止缓存。见[处理器](../apps/admin/src/app/api/company/numeric-facts/route.ts)。

### 商户企业档案：查询待同步的页面草稿（B3-01）

`GET /api/company/pending-sync-pages` 按商户会话读取本租户各页面**当前草稿版本**。页面若还引用已被新确认数值替代的成立年份、员工人数、厂房面积、产线数或年产能，就在清单中出现一次。连续多次替代和引用索引上线前保存的版本也计入。当前草稿已改用新事实的页面不再列出。接口不修改、重新绑定或发布页面。

成功响应形如 `{"pages":[{"pageId":"…","siteId":"…","route":"/","draftVersion":1}],"nextCursor":null}`。每次按页面 ID 顺序检查至多 50 份当前草稿。如果 `nextCursor` 不是 `null`，把它原样传入 `?after=<nextCursor>` 继续；**即使本轮 `pages` 为空也不能提前结束**。不返回事实值、页面内容或引用位置。

会话成员须同时有 `fact.manage` 和 `page.edit` 的读权限。未登录返回 401、没有权限返回 403、无效游标返回 400、服务不可用返回 503。所有响应禁止缓存。见[处理器](../apps/admin/src/app/api/company/pending-sync-pages/route.ts)。

### 商户企业档案：读取贸易条款（B3-02）

`GET /api/company/trade-terms` 不接受参数，只按后台会话中的租户、成员及 `fact.manage` 读权限查询。成功返回 `{"tradeTerms":{"incoterms":["FOB"],"ports":["Hai Phong"]}}` 一类结果；只返回已保存的 `incoterms`、`ports`、`payment_methods`、`sample_policy`、`warranty`、`after_sales`。尚无档案时 `tradeTerms` 为 `null`，已有档案但未设条款时为 `{}`。此接口不写入、不替报价单选择默认值，也不返回事实账本中的交期和起订量。

未登录返回 401，非在任成员或无此权限返回 403，服务不可用返回 503。所有响应禁止缓存。见[处理器](../apps/admin/src/app/api/company/trade-terms/route.ts)。

### 商户企业档案：修改付款方式（B3-02）

先用 `GET /api/company/trade-terms` 读取原值，再同源提交 `PUT /api/company/trade-terms/payment-methods`（`Content-Type: application/json`）。例：`{"expectedPaymentMethods":["T/T"],"paymentMethods":["T/T","L/C"]}`。首次设置时原键不存在，传 `expectedPaymentMethods: null`。新值为按顺序保存的文字列表（最多 32 项，每项不超过 128 个 UTF-16 代码单元，非空白、无控制字符、不重复）；`[]` 明确保留空列表，`null` 则删除该键。本接口只改档案里的方式名称，不配置实际支付账户，不收费，也不变更报价或付款单。

需要有效商户成员的 `fact.manage` 写权限，且租户处于开通中或有效状态。成功返回 `{"paymentMethods":["T/T","L/C"],"changed":true}`；重复保存同一目标返回 `changed:false`，不重复审计。旧值不同返回 409，档案不存在返回 404，不代为建档。无会话返回 401，越权或不同源返回 403，正文或字段不合法返回 400，超过 32 KiB 返回 413，非 JSON 媒体类型返回 415。所有响应禁止缓存。见[处理器](../apps/admin/src/app/api/company/trade-terms/payment-methods/route.ts)。

## 2. 模块之间的接口（已有）

`@platform/core` 的主入口导出的都是不依赖数据库、可以在任何环境里用的类型和纯函数：

| 模块 | 内容 |
|---|---|
| `authz` | 六个角色、权限矩阵（共用规范 5.2）、`can` / `assertCan` / `accessOf`、信任等级门槛、各动作的自主度 |
| `country-code` | 把人输入的国家名或代码换成两位国家代码（`countryCodeFromText`、`countryCodesByName`、`currentRegionCode`） |
| `state-machines` | 十二个状态机（共用规范 5.1）、`canTransition` / `assertTransition` / `nextStates` |
| `money` | 最小货币单位与 micros 两种整数金额、加价、汇率折算、token 成本（ADR-0006） |
| `fact` | 事实的七种值、事实引用 `{"$fact": "<编号>"}`、扫描、发布前校验、按语言格式化与替换 |
| `events` | 领域事件目录与信封、载荷校验 |
| `data-level` | 四级数据分级与判定函数 |
| `errors` | `AppError` 与错误码（下面第 4 节） |
| `locale` | 后台语言、站点语言、语言协商 |
| `subdomain-names` | Workspace (site subdomain) name rules shared by sign-up and site domains: reserved, brand and look-alike names |
| `net-safety` | 出站地址与上传内容的安全判定：私网与保留地址（含 NAT64、映射与展开写法）、协议与保留主机名的静态检查、解析结果复核、按魔数核对上传声明类型与主动内容嗅探（I6-06） |
| `pdf-normalizer` | 上传 PDF 沙箱全结构规范化适配器：解开对象流、间接长度与过滤器链（Flate、ASCII85、ASCIIHex、LZW、RunLength）及 TIFF / PNG 预测器后再做主动内容检查，损坏、加密或超出解压预算一律按不安全拒绝（FU-M-I6-PDF-NORMALIZE） |
| `ports` | 模块之间的服务接口类型：请求上下文、审计、事件发件箱、读事实、余额闸、模型网关、工作流、常设授权、通知 |
| `platform-models` | 从 `AI_GATEWAY_BASE_URL`、`AI_GATEWAY_MODEL` 读出本部署真正能调用的模型（`parsePlatformModels`） |

`@platform/sitespec` 导出站点配置的结构定义与工具：字段类型、区块定义与注册表、页面与整站校验、区块版本迁移、JSON Patch 与给模型用的受限补丁、主题与对比度、导出给模型的 JSON Schema。

`@platform/industry-packs` 导出纯数据驱动的行业包注册表与引擎（`GLOBAL_ATTRIBUTES`、`LIGHTING_PACK`、`APPLIANCE_PACK`、`createDefaultIndustryRegistry`、`resolveAttributesForCategory`、`evaluateIndustryClaims`、`generateOnboardingConfig`、`diffPackVersions`）。

`@platform/guards` 导出确定性安全与合规闸门（`checkInputLimits`、`detectPromptInjection`、`wrapUntrustedData`、`buildBuyerSafeContext`、`scanClaimsAndOutput`、`computeTextSimilarity`、`evaluateSocialPublishGates`、`runSiteReleaseQa`）。

`@platform/ai-gateway` 对接 `@platform/core` 的 `ModelGateway` 接口，导出五条硬规则路由（`selectModelEndpoint`）、双向 PII 脱敏与还原（`redactPiiText` / `restorePiiText` / `redactPiiPayload` / `restorePiiPayload`）、网关执行器（`createModelGateway`）、提示词版本库与评估防泄漏门禁及 96 例注入语料（`createPromptEvalRegistry`、`BUILTIN_ATTACK_CORPUS`）以及事实优先多租户混合检索（`createKnowledgeRetrievalEngine`）。

`@platform/workflows` 导出持久化工作流执行器与自动运行前置守卫（`assertMinimalWorkflowPayload`、`createWorkflowEngine`、`createAutopilotGuard`）。

`@platform/adapters` 导出外部系统统一契约、9 项开源组件目录、本地 `builtin` / `sandbox` 套件（`OSS_COMPONENT_CATALOG`、`resolveAppProfile`、`assertSandboxAllowed`、`assertNoCardholderData`、`createProvisionOrchestrator`、`createAdapterSuite`）以及预付钱包与并发余额闸账本引擎（`createBuiltinWalletLedger`、`THIRD_PARTY_UNIT_COSTS_MICROS_USD`）。

`@platform/tenancy` 导出租户身份、成员角色权限守卫、24 小时所有权转让、支持代入、KYB 企业验证与信任分级及跨系统停用清除服务（`createTenancyService`）。

`@platform/parser`（`apps/parser`）导出进程内无外网安全进件解析、脱宏防炸弹与五源候选事实导入引擎（`createIntakeParserEngine`）。

`@platform/catalog-facts` 导出事实账本（人类确认铁律与冲突分组）、企业证书与到期撤下联动、产品 PIM、素材第三方水印门禁及术语锁与翻译记忆服务（`createCatalogFactsService`）。

`@platform/site-engine` 导出受限对话补丁改站、多语言过期追踪、边缘静态站点托管与 Cookie/管理域隔离、同形异义防仿冒子域名与 TXT 先验后切自定义域、孤儿 CNAME 清扫及 JSON-LD / Sitemap / Robots 生成服务（`createSiteEngine`）。

`@platform/crm-inquiries` 导出欠费免费邮件保底通知、买家询盘反垃圾与可靠投递、收件箱轮询分配与 2FA CSV 导出、事实绑定回复草稿、客户线索及欧盟 AI 法披露客服服务（`createCrmInquiriesService`）。

`@platform/trade-payments` 导出收款账户变更 24 小时冷静期、形式发票防篡改二维码、人工必审报价单与修订作废、里程碑托管收款、Webhook 10 次重放幂等与乱序容忍、小时级主动对账补单、零平台抽佣结算及财务 2FA 原路退款服务（`createTradePaymentsService`）。

`@platform/growth-ops` 导出社媒连接与周内容计划、C2PA 媒体披露门禁、无 Cookie 访问统计与归因周报、SHA-256 不可篡改哈希链审计账本（`createImmutableAuditLedger`）、跨租户工单强制审计、恶意租户一键紧急冻结、GDPR 权利工单及 5 分钟探针 SLO 服务（`createGrowthOpsService`）。

`@platform/orchestration` 导出全平台 13 包统一纯后端装配运行时（`createPlatformBackendRuntime`），涵盖 A3 11 步自助开通向导、A7 四项一键自助诊断与零写副作用帮助问答、H7 经营助手（严格继承成员 RBAC 权限、外部副作用动作强制走 H6 待确认卡、100 句意图分类路由）及 CH-1 至 CH-7 七条核心主链路集成编排。

`@platform/api-server` 导出商户后台与平台运营台过程路由器（`createPlatformApiServer`），强制每个过程声明权限与读写模式，自动从会话绑定 `TenantContext`（剥离伪造 `tenantId`），内置幂等重放缓存、游标分页、`VIEWER` 联系方式脱敏及 24 个错误码到 HTTP 状态与中英文公开提示的映射。

`@platform/storefront-worker`（`apps/storefront-worker`）导出标准 Web Fetch 边缘网关（`createStorefrontWorker`），统一承载买家静态站点快照、同域 `/_api/*` 买家端接口与独立域名 `/webhooks/payment` 验签幂等回调。

`@platform/renderer`（`apps/renderer`）导出 C1 完整 40+ 区块注册表、行业各 3 套差异化主题与 C7 服务端确定性静态站点编译器及性能预算审计器（`createStaticSiteRenderer`）。

`@platform/oss-governance` 导出 J5 九个有状态自托管开源系统的摘要锁定、出网白名单、密钥隔离、排除 `enterprise` 目录审计器与 CycloneDX 1.5 SBOM 生成引擎（`createOssGovernanceEngine`）。

`@platform/db-repositories` 导出对接 `@platform/db`（PostgreSQL / PGlite + RLS）的真实 SQL 持久化仓储（`createPgDatabaseRepositories`），覆盖租户建档、事实账本与使用引用、站点唯一 `LIVE` 版本发布、询盘幂等落库及 `audit_log` 只增不改写入。

`@platform/scheduler` 导出全平台八大后台定时巡检守护引擎（`createPlatformScheduler`），提供分布式租约互斥锁与单任务死信隔离。

`@platform/webhooks-and-channels` 导出邮件退信/投诉回调与 `R-057` 脱敏 `suppression_list` 守卫、发信投诉率熔断、社媒回执验签幂等及多渠道入站防注入总线（`createWebhooksAndChannelsHub`）。

`@platform/launch-readiness` 导出方案 §8.4 上线前九项检查实测器与 20 家合成种子商户评估套件（`createLaunchReadinessRunner`，命令行入口 `pnpm launch:check`）。

`@platform/db` 的主入口只导出带角色与租户上下文的数据库入口（`connectFromEnv`、`asTenant` / `asPublic` / `asPlatform`）和相关的错误类型。

## 3. 约定（适用于以后的全部对外接口）

- **鉴权**：后台接口从会话得出用户、租户、角色与单独授权，构造 `TenantContext`；每个过程声明它要的权限（`Permission`）与读写模式，统一由守卫检查。没有声明权限的过程不许上线。
- **租户**：租户永远从会话得出，不从请求参数取。每个接口都有“用甲的身份访问乙的数据必须失败”的测试。
- **幂等**：会产生副作用的写接口接受幂等键；回调接口按“来源加事件编号”去重。
- **分页**：游标分页，`limit` 1 到 100。
- **金额**：最小货币单位的整数加币种；用量类金额用 micros。接口里不出现浮点金额。
- **时间**：ISO 8601，带时区；按用户时区显示是前端的事。
- **限流与人机验证**：买家端接口全部限流；写入类接口过人机验证。
- **个人数据**：只读角色看不到买家联系方式；日志与模型调用记录里不出现邮箱和电话。

## 4. 错误码

`AppError.code` 是稳定的机器可读代码，界面文案按它查多语言文本，不直接展示内部信息。

| 代码 | HTTP | 含义 |
|---|---|---|
| `unauthenticated` | 401 | 没登录或会话失效 |
| `forbidden` | 403 | 没有这项权限 |
| `not_found` | 404 | 不存在，或不属于当前租户（两者对外不区分） |
| `invalid_input` | 400 | 入参不合法 |
| `validation_failed` | 422 | 内容没通过结构或业务校验 |
| `conflict` / `invalid_state` / `invalid_transition` / `idempotency_conflict` | 409 | 状态冲突、非法的状态流转、幂等键冲突 |
| `precondition_failed` | 412 | 前置条件不满足 |
| `rate_limited` | 429 | 被限流 |
| `insufficient_balance` / `budget_exceeded` | 402 | 钱包余额不够；到了预算上限 |
| `trust_level_required` | 403 | 信任等级不够 |
| `consent_required` / `eligibility_required` / `data_level_forbidden` | 403 | 模型调用被守卫拦下：缺同意书、缺资格、数据级别不允许 |
| `grant_required` / `automation_paused` | 403 / 409 | 没有有效的常设授权；自动化被暂停 |
| `gate_blocked` / `fact_unconfirmed` | 422 | 被程序闸门拦下；引用的事实不可用 |
| `external_unavailable` | 503 | 外部系统不可用 |
| `not_implemented` | 501 | 这个档位下没有实现 |
| `internal` | 500 | 内部错误（细节不对外） |

## 5. 商户品牌标志预检（B3-04）

`GET /api/company/logo-preflight` 不接受参数。以当前会话租户的 `brand.logo_asset_id` 为准，要求有效成员有 `product.manage` 的读权限。尚未选标志时返回 `{"logo":null}`。选了标志时，例如：

```json
{"logo":{"assetId":"00000000-0000-4000-8000-000000000001","width":300,"height":200,"resolution":"MEETS_MINIMUM","recordedVariants":{"light":true,"dark":false,"favicon":true}}}
```

`resolution` 是像素尺寸检查，不是整体画质或准许发布的判定。位图低于 300×200 的任一边为 `BELOW_MINIMUM`；尺寸缺失或无效为 `UNKNOWN`；SVG 和非图片不适用位图门槛，返回 `NOT_APPLICABLE`。三个布尔值只表示当前标志已有哪类派生记录，不验证存储内容、不生成文件、不返回对象存储地址。未登录为 401；非在任成员或无读取权限为 403；服务不可用为 503。每种响应都禁止缓存。
