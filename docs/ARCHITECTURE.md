# 技术架构

- 架构版本：A1（2026-11-25）
- 依据：开发方案 V4.4 第 4 节；本机实测环境（`docs/ENVIRONMENT.md`）；架构决策记录（`docs/ADR/`）
- 本文件描述**实际采用的**架构。每一节都标了现状：已实现、进行中、未开始。以代码为准，文档落后时改文档。

## 1. 一张图

```
访客 ──▶ 平台官网 www ─────────────┐
商户 ──▶ 商户后台 admin（PWA）──────┤  tRPC（后台内部，类型安全）
员工 ──▶ 平台运营台 ops ────────────┤
买家 ──▶ 买家站点（静态快照）        │
          └─ /_api/*（询盘、统计）──┤  REST（Hono，对外稳定）
回调 ──▶ api（支付机构、聚合商、邮件）┘
                                     ▼
        ┌───────────────── packages/core 领域服务 ─────────────────┐
        │ 事实账本 · 产品 · 站点 · 询盘 · 客户 · 报价 · 收款 · 社媒 │
        └──┬─────────────┬──────────────┬──────────────┬───────────┘
           ▼             ▼              ▼              ▼
     packages/guards  packages/      packages/     packages/adapters
     事实校验·声明扫描  workflows     ai-gateway     每个外部系统一个接口
     七道闸门·发布质检  持久化工作流   路由·守卫·脱敏   builtin / sandbox / 真实
           │             │           ·计量            实现按档位切换
           └─────────────┴──────┬───────┴──────────────┘
                                ▼
                     packages/db  →  PostgreSQL（行级安全、组合外键、pgvector）
```

## 2. 六条原则怎么落到代码结构上

| 原则 | 落点 |
|---|---|
| 事实账本先于一切生成 | 对外内容里的数值、证书、客户名只能是 `{"$fact": "<id>"}` 引用；渲染与发帖前由 `packages/guards` 校验引用的事实已确认、未过期，并写 `fact_usage` |
| 模型提方案，程序做决定 | 模型调用只在 `packages/ai-gateway`；它返回的永远是待校验的 JSON，由确定性程序用 Schema 校验后才进入业务。模型没有任何带副作用的工具 |
| 全自动建立在授权和闸门之上 | 一切对外副作用（发帖、发信、发起收款）都是工作流里的一步，执行前查常设授权与闸门结果，带幂等键，可一键停 |
| 平台不碰钱，也不碰卡号 | 收款只发起请求、接收回调、对账；库里没有任何卡号字段；钱包只记平台自己的模型与第三方用量费 |
| 租户隔离写在数据库里 | 见第 5 节 |
| 有高星开源就用，都经适配器 | 见第 6 节与 ADR-0003 |

## 3. 单仓结构与现状

| 目录 | 职责 | 现状 |
|---|---|---|
| `packages/db` | SQL 迁移、行级安全、数据访问层、数据库测试 | 已有基线和数据访问层。九组共 58 份业务迁移及配套 SQL 断言已落盘，跨域集成和整套真库验收仍待完成 |
| `packages/db-repositories` | 基于 `@platform/db` 的真实 SQL 持久化仓储桥接层 | 已实现对接基线表（`0001..0006`）与 PostgreSQL RLS 的租户建档、事实账本（人类确认铁律与唯一确认值替换）、`fact_usage`、站点唯一 `LIVE` 版本发布、询盘幂等落库及 `audit_log` 只增不改仓储（在 `pglite` 与 `bridge` 双引擎下共 20 项测试通过） |
| `packages/core` | 领域服务，模块之间唯一允许的调用面 | 共享内核已实现并过独立验收测试（错误码、权限矩阵、十二个状态机、金额、事实引用、领域事件、数据分级、语言、内部接口类型）；领域服务随各模块补上 |
| `packages/sitespec` | 站点配置与全部组件的结构定义（类型与 JSON Schema） | 已实现结构、校验、补丁、主题、Schema 导出与首批 16 个区块；其余区块随 C1 补上 |
| `packages/blocks` | 买家站点的 React 组件与主题 | 未开始 |
| `packages/ai-gateway` | 模型网关、路由函数、脱敏、计量 | 已实现 H1 五条硬规则路由/双向 PII 脱敏/JSON Schema 重试/加价计量、H3 提示词版本库/评估集 holdout 隔离/96 例注入回归集与 H4 事实优先多租户混合检索（138 项独立验收测试通过）；真实端点凭据与数据库落表随 FRZ-04 / B-005 接入 |
| `packages/workflows` | 工作流定义与持久化执行 | 已实现工作流执行器、最小载荷守卫、断点续跑、逆序补偿、租户公平并发、人工审批超时与 `AutopilotGuard`（22 项独立验收测试通过）；数据库存储适配器随 FRZ-04 接入 |
| `packages/guards` | 事实校验、声明扫描、七道闸门、发布质检 | 已实现 H5 输入与防注入护栏、买家安全上下文裁剪、F3 七道社媒闸门与 C6 整站发布质检引擎（125 项独立验收测试通过） |
| `packages/adapters` | 外部系统的适配器 | 已实现统一适配器契约、9 项开源组件目录、跨系统租户编排、`local` 档 `builtin`/`sandbox` 套件及 A5/I4 预付钱包账本、50 并发余额闸、五币种汇率折算与每日对账引擎（38 项独立验收测试通过） |
| `packages/tenancy` | 开户编排、租户与外部系统的映射 | 已实现 A1 注册/OTP 频控/步进验证、A2 六角色权限矩阵守卫/24h 所有权转让/支持代入、A4 首充后 KYB 验证/信任分级/受控证照审计及 CH-5 跨系统停用清除（23 项独立验收测试通过） |
| `packages/industry-packs` | 灯饰、小家电两个数据包 | 已实现纯数据驱动引擎、通用层属性及灯饰（6 细分）、小家电（4 细分）完整数据包与种子评估集分配（25 项独立验收测试通过） |
| `packages/catalog-facts` | 事实账本、企业档案、产品 PIM、素材库与术语记忆 | 已实现 B2 人类确认铁律与冲突检测、B3 企业证书与到期自动撤下联动、B4 多变体产品目录、B5 素材第三方水印门禁及 B7 术语锁定与翻译记忆（21 项独立验收测试通过） |
| `packages/site-engine` | 网站受限改站、边缘静态路由、域名证书与 SEO | 已实现 C2/C4 受限补丁改站、C5 过期译文追踪、C7 边缘静态托管与 Cookie/管理域隔离、C8 同形异义防仿冒子域名/TXT 自定义域/孤儿 CNAME 清扫及 C9/C10 JSON-LD 与 robots（28 项独立验收测试通过） |
| `packages/crm-inquiries` | 通知中心、询盘反垃圾、收件箱、回复草稿与 AI 客服 | 已实现 A6 欠费免费邮件保底通知、D1 询盘反垃圾/幂等去重/短时合并/零完整 IP 留存/合成探针隐身、D2 收件箱分配与 2FA 导出、D3 事实绑定回复草稿、D4 客户线索及 D5 欧盟 AI 法披露客服（24 项独立验收测试通过） |
| `packages/trade-payments` | 报价单与形式发票、收款户保护、里程碑收款与对账退款 | 已实现 E1 报价单强制人工批准与防篡改二维码、E2 收款账户变更 24h 冷静期、E3 里程碑托管收款与 Webhook 10 次重放幂等/乱序不倒退/主动对账补单及 E4 零平台抽佣流水与 2FA 退款（21 项独立验收测试通过） |
| `packages/growth-ops` | 社媒计划、无 Cookie 统计归因、哈希链审计与风控合规 | 已实现 F1/F2/F4 社媒连接/周计划/C2PA 披露门禁、G1..G4 无 Cookie 访问统计与归因周报、I3 SHA-256 不可篡改哈希链审计账本、I1/I2 跨租户工单强制审计与恶意租户一键紧急冻结及 I5/I6 GDPR 权利工单与 5 分钟探针 SLO（22 项独立验收测试通过） |
| `packages/orchestration` | 自助开通向导、一键自助诊断、经营助手及全平台纯后端集成运行时 | 已实现 A3 11 步开通向导/所有权声明/最低就绪/水印禁发/最多 2 次提醒、A7 四项一键诊断与零写副作用帮助问答、H7 经营助手 RBAC 继承/确认卡/100 句意图路由及 CH-1..CH-7 七条主链路纯后端端到端装配（27 项独立验收测试通过） |
| `packages/api-server` | 商户后台与平台运营台过程路由器、强制权限守卫与错误码映射 | 已实现零裸接口注册守卫、会话租户强绑定（自动剥离伪造 `tenantId`）、24 错误码 HTTP 精确映射与中英公开文案、幂等重放缓存、游标分页、`VIEWER` 联系方式脱敏及 16 个预置后台/运营过程（23 项独立验收测试通过） |
| `packages/oss-governance`、`infra/selfhosted` | 九个有状态自托管开源系统加固编排、许可/出网/密钥隔离审计与 SBOM | 已实现 `infra/selfhosted/` 九系统 `@sha256` 摘要锁定编排定义、14 天冷静期与 LiteLLM/Chatwoot 排除 `enterprise` 审计、模型密钥最小隔离、出网白名单校验及 CycloneDX 1.5 SBOM 自动生成器（18 项独立验收测试通过；真实容器拉起受本机 `B-004` 阻塞） |
| `packages/scheduler` | 全平台八大后台定时巡检与批处理守护引擎 | 已实现分布式租约互斥锁、单任务故障隔离进死信队列及证书到期撤下、孤儿 CNAME 清扫、收款户冷静期激活、小时级支付补单、5 分钟合成探针、询盘超时与留存清理、向导流失提醒、每日账本与哈希链摘要八大定时巡检（18 项独立验收测试通过） |
| `packages/webhooks-and-channels` | 邮件退信/投诉不再发送名单、社媒回执与多渠道入站消息总线 | 已实现 `R-057` 零明文 SHA-256 脱敏 `suppression_list` 墓碑守卫、D3 发信投诉率超标自动熔断、社媒发布与互动回执验签幂等及 WhatsApp/邮件/Zalo 入站消息 H5 防注入包裹（19 项独立验收测试通过） |
| `packages/launch-readiness`、`tools/accept/launch-check.mjs` | 方案 §8.4 上线前九项检查一键实测引擎与 20 家合成商户基准 | 已实现覆盖九项上线门槛的实时探测与 20 家合成种子商户（灯饰 10 + 小家电 10）从事实确认到静态编译与 C6/CWV 全链路评估（14 项独立验收测试通过） |
| `packages/editor-engine` | C3 无头可视化编辑器状态机、排他编辑锁、事实防直改、撤销重做与 7 天预览引擎 | 已实现桌面拖拽/手机简易模式边界、事实绑定防直改与解绑扫描、AI 图禁入实拍位、必需区块防删复制、乐观锁自动保存、TTL 排他编辑锁、版本对比/恢复、同源静态预览、`R-112` 一键作废及 `R-111` 禁删已发布页（21 项独立验收测试通过） |
| `packages/marketing-funnel` | I7 平台官网中英双语自举 `SiteSpec`、CWV/质检核验、注册获客漏斗与租户可移植导出 | 已实现官网自用本平台静态渲染器与 C6 质检（严格限定中英双语）、UTM/引荐/直访至首充四阶段幂等转化漏斗及步进验证 SHA-256 租户导出包（16 项独立验收测试通过） |
| `packages/migration-auditor` | `FRZ-04` 64 份数据库迁移脚本只读静态审计器 | 已实现零改动静态词法解析 64 份 SQL 迁移（核验 205 张表全登记、`SECURITY DEFINER` 搜索路径、只增不改表权限、零违规跨段外键及 9 项 `FRZ-04` 前置条件，16 项独立验收测试通过） |
| `packages/local-server` | 全平台零端口多主机 Web Fetch 全栈联调集群 | 已实现统一按 Host 分发 `admin` / `ops` / `www` / `webhooks` / 买家站点边缘 Worker，串联编辑器改站、一键编译发布、买家询盘、回调验签、八大定时巡检与运营紧急冻结全闭环（14 项独立验收测试通过） |
| `packages/i18n` | 后台与通知的文案（zh-CN、en） | 已有骨架、中英文文案与语言协商；文案随各模块补上 |
| `apps/admin`、`apps/www`、`apps/ops` | 三个 Next.js 应用，互不共享 Cookie | admin 已有技术验证骨架（外壳、中英文切换、连库、健康检查接口及 4 项接口测试）；后端过程处理器已在 `packages/api-server` 就绪，前端界面待随 `FRZ-09` 完成 |
| `apps/storefront-worker` | 买家站点的路由与买家端接口入口；同一份代码跑在本机 Node 与 Cloudflare Workers | 已实现兼容 Node 与 Workers 的无状态 Fetch 边缘网关（静态快照与安全头、`/_api/inquiry`、`/_api/pageview`、`/_api/chat`、`/_api/quote/:token`、`/_api/invoice-verify/:token` 及 `POST /webhooks/payment` 验签幂等，22 项独立验收测试通过） |
| `apps/renderer` | 把站点配置渲染成静态文件 | 已实现 C1 完整 40+ 外贸 B2B 区块扩展注册表、灯饰与小家电各 3 套非换皮差异化主题（WCAG 2.2 AA 对比度达标）、C7 服务端确定性静态 HTML/内容哈希 CSS/按需脚本/离线搜索索引编译器与 Core Web Vitals 性能预算审计（20 项独立验收测试通过） |
| `apps/parser` | 进件安全校验、脱宏防炸弹与无外网进程内资料解析器 | 已实现 B1 魔数/防炸弹/SVG 脚本拦截、OOXML/PDF 脱宏、进程内文档分块解析、智能表格映射与五源候选事实导入管线（18 项独立验收测试通过）；重版式 OCR 容器服务随生产档位接入 |
| `tools/eng`、`tools/dev`、`tools/accept` | 工程状态、多模型协作工具（`collab.mjs`）、双池与跨账号接力（`agy-relay.mjs`）、开发服务栈、默认本地验收（`pnpm accept`） | 已实现（含 `M-J2` 协作契约检验与 `.agents/hooks.json` 自动切池接力），构建和在线依赖审计可通过参数单独启用 |
| `.claude/workflows` | 可复用的多 Agent 流程：模块开发流水线、独立审查（按名调用，见 ENG-07） | 已实现 |

各包直接导出 TypeScript 源码，不设构建步骤：Node 22 直接运行，Vitest 与 Next.js 各自转译。相对导入写明 `.ts` 扩展名，只用可擦除的语法。

## 4. 档位

`APP_PROFILE` 决定每个适配器用哪个实现。

| 档位 | 用途 | 外部系统 |
|---|---|---|
| `local` | 本机开发与自动化测试 | 九个开源系统用 `builtin`；需要外部账号的服务用 `sandbox`（确定性的假实现，界面和日志都标明） |
| `staging` | 预发，与生产同构，合成数据 | 逐个切到真实的开源系统与各家的沙箱环境 |
| `production` | 生产 | 真实系统与真实凭据；`sandbox` 实现在这个档位拒绝启动 |

`sandbox` 实现产生的结果在数据里带 `sandbox = true` 一类的标记，统计与验收不把它算作真实集成。

## 5. 多租户隔离

1. 每张业务表都在登记簿 `table_registry` 里，分租户表与平台表；全部启用并强制行级安全。
2. 租户表之间的外键都带 `tenant_id`；数据库拒绝跨租户引用。
3. 应用进程用登录角色连接，它没有任何表权限；每个事务开头由 `@platform/db` 切到 `app_user`、`app_public` 或 `app_platform`，并设置当前租户。每类进程一个登录角色，只能切到它用得到的角色（买家端进程只能切到 `app_public`），启动时核对连接身份。业务代码拿不到不带上下文的连接，不能嵌套事务；事务句柄随事务结束失效。迁移由不带超级权限的库所有者执行，它不切角色时同样被行级安全挡住。
4. 买家端角色默认零权限，逐表逐列授予。
5. 运营台跨租户访问要给出员工与理由，写审计日志。
6. `packages/db/tests/invariants.test.ts` 逐表核对上面几条；新表不合规，测试直接失败。
7. 对象存储按租户分前缀、短期签名链接；缓存键、队列任务、向量检索都带租户标识。（未开始）
8. 外部系统里的数据不在行级安全之内：每个系统按租户建独立的组织或账户，映射存在 `ext_tenant_map`，各有跨租户测试。（未开始；本机档位没有外部系统）

## 6. 外部系统与适配器

接口定义在 `packages/adapters`，业务代码只认接口。完整的取舍见 ADR-0003。

| 能力 | 生产档位的目标系统 | 本机档位 | 状态 |
|---|---|---|---|
| 登录与组织 | Logto | `builtin`：邮箱验证码、会话、两步验证、邀请 | 本机 `builtin` 已实现（`packages/adapters` + `packages/tenancy`） |
| 模型网关 | LiteLLM | `builtin`：OpenAI 兼容客户端、路由、主备、计量 | 本机 `builtin` 已实现（`packages/ai-gateway`） |
| 计量与钱包 | Lago | `builtin`：自建账本 | 本机 `builtin` 已实现（`packages/adapters` `BuiltinWalletLedger`） |
| 通知 | Novu | `builtin`：渠道适配层；邮件落到本机收件箱沙盒 | 本机 `sandbox` 已实现（`packages/adapters` + `packages/crm-inquiries`） |
| 收件箱与会话 | Chatwoot | `builtin`：最小收件箱 | 本机 `builtin` 已实现（`packages/crm-inquiries`） |
| 工作流 | Trigger.dev | `builtin`：建在 `workflow_run`、`workflow_step` 上的持久化执行器 | 本机 `builtin` 已实现（`packages/workflows`） |
| 站点统计 | Umami | `builtin`：自建事件表 | 本机 `builtin` 已实现（`packages/growth-ops`） |
| 提示词与评估 | Langfuse | `builtin`：自建调用记录与评估表 | 本机 `builtin` 已实现（`packages/ai-gateway`） |
| 收款编排 | Hyperswitch（PayPal）；Airwallex 直连 | `sandbox`：假的支付机构，回调可重放 | 本机 `sandbox` 已实现（`packages/adapters` + `packages/trade-payments`） |
| 模型端点 | DeepSeek、阿里云百炼国际站、Anthropic、OpenAI | `sandbox`：确定性的假模型，按任务返回符合 Schema 的 JSON | 本机确定性网关已实现（`packages/ai-gateway`） |
| 社媒 | bundle.social | `sandbox` | 本机 `sandbox` 已实现（`packages/adapters` + `packages/growth-ops`） |
| 对象存储与边缘 | Cloudflare（边缘存储、KV、Workers、自定义域名） | 本地目录/内存实现同一接口 | 本机 `builtin` / `sandbox` 已实现（`packages/adapters` + `packages/site-engine`） |
| 邮件、短信、推送 | Amazon SES、各国短信通道、Web Push | 本机收件箱沙盒 | 本机 `sandbox` 已实现（`packages/adapters`） |
| 企业验证与制裁筛查 | 待选型 | `sandbox` 加人工审核队列 | 本机 `sandbox` 已实现（`packages/adapters` + `packages/tenancy`） |

**产品的模型推理与开发用的 Claude 订阅完全分离。**网关只读取 `.env` 里配置给产品的密钥；没有密钥的端点不启用。

## 7. 三条关键链路（本机档位）

**买家打开商户站点。**请求到 `storefront-worker`，按域名查“域名 → 租户与当前发布版本”，从对象存储取对应版本的静态文件，加安全响应头返回。后台是否在线不影响这一步。

**买家提交询盘。**表单提交到同域的 `/_api/inquiry`；校验人机验证、限流、大小；用 `app_public` 角色写入询盘并入队，写入成功才算成功。工作流依次做垃圾评分、脱敏、摘要与翻译、通知商户、给买家发回执。

**商户发布网站。**冻结草稿生成候选版本 → 自动质检（事实校验、声明扫描、必需页面、断链、表单投递测试）→ 渲染成静态文件上传 → 切换指针并冒烟检查，失败自动切回上一版本。

## 8. 运行与部署

本机：一个监管进程托管 PostgreSQL 与各应用，经 Desktop 的 Preview 通道启动（ADR-0001）。生产：新加坡区域的托管容器与托管 PostgreSQL，边缘在 Cloudflare，见 `docs/DEPLOYMENT.md`。

## 9. 版本记录

| 版本 | 日期 | 变化 |
|---|---|---|
| A1 | 2026-11-25 | 初版：ADR-0001 至 0005 |
