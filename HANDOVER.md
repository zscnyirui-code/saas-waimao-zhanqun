# 会话交接

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的交接说明写在自动区之外。

## 2026-11-28 · 全量 596 功能点源码复核校准与三 AI 无提示接手交接（真实总完成度约 28.5%–32.6%）

**任何会话（Claude / GPT Codex / Gemini）启动或收到“继续”时，无需所有者额外提示，直接按本节真实进度与角色分工接续开发。** 全量逐点复核台账见 [FP-AUDIT-2026-11-28.md](docs/engineering/FP-AUDIT-2026-11-28.md)，需求矩阵见 [TRACEABILITY.md](docs/TRACEABILITY.md)。

### 1. 真实开发进度基准（已回调修正 `.eng/state.json` 虚高标记）
- **产品真实总完成度**：**约 28.5%–32.6%**（Claude 抽样与 Gemini 596/596 全量逐条源码核查结论一致；`main` 既有 70 步 `pnpm accept` 门禁全绿）。
- **596 个本轮功能点真实账本分布**（原标 `108 verified + 488 implemented` 已按源码实况回调）：
  - **`verified`：9 个（1.5%）**——仅正式完成交叉评审闭环的 `M-J2`（`J2-01..09`）；原标 108 个 `verified` 中查出 27 个半实现/未写虚标项已全部降级。
  - **`implemented`：111 个（18.6%）**——纯数据行业包、SiteSpec 契约、静态编译器、安全护栏与门禁等纯代码自身已完整无缺口项（待走 `M-*` 模块评审升 `verified`）。
  - **`in_progress`：316 个（53.0%）**——核心规则已写但仍在内存 `Map`、缺后台 UI 或跑在本地沙盒替身（128 个），以及仅写一半子规则的半实现项（188 个）。
  - **`planned`：160 个（26.8%）**——完全未写或仅字段占位（145 个，重灾区：`B3` 企业档案 8/8 未写、`B4` 目录 10/13 未写、`B5` 媒体 5/9 未写、`C2` AI 建站器 9/12 未写、`A6` 通知 9/13 未写、`D3` AI 回复 8/11 未写、`F4` 合成 7/9 未写、`G1-G4` 漏斗周报 12/23 未写，及 `C5-03` 缺 `hreflang`、`C6-09` 缺自动回滚、`C6-12` 缺增量构建），外加线下法务/选型条款（15 个）。
- **三大结构性缺口**：① **真库落表率 7.1%**（393 个有状态点仅 28 个走 SQL，365 个在内存 `Map`）；② **后台前端界面 0%**（345 个需 `apps/admin` 或运营台界面的功能点待建）；③ **外部与九大自托管容器真实连通 0/93**（全为本地沙盒替身，受 `B-004..B-011` 约束）。

### 2. 三模型免提示直接接手分工（严格按 `task claim` 防冲突）
1. **Claude（`--actor claude`）优先接手**：
   - **收口已中断底座**：`recover` 后重认领并完成 `ENG-01`、`ENG-05`、`FRZ-03`、`FRZ-08`。
   - **合拢数据库迁移（`FRZ-04`）**：所有者已批 **41 条裁定全按默认值**（见 [FRZ04-AUDIT-AND-DECISIONS.md](docs/engineering/FRZ04-AUDIT-AND-DECISIONS.md)，可用 `@platform/migration-auditor` 校验 64 份 SQL）。**红线：`FRZ-04` 合拢前切勿重启自动迁移真库的 `stack`。**
   - **推进商户后台设计与界面（`FRZ-09`）**：按 `CLAUDE.md §4` 经官方 Figma MCP 出稿并实现 `apps/admin`（前端开写前必查 `node tools/dev/mwg.mjs`），挂载 `@platform/orchestration` / `@platform/api-server`。
2. **GPT / Codex（`--actor codex`）与 Gemini（`--actor gemini`）优先接手**：
   - **补齐纯后端空心模块与漏项**：优先补齐 `B3`、`B4`、`B5`、`C2`、`C5-03`（`hreflang`）、`C6-09/12`、`A6`、`D3`、`F4`、`G1-G4`、`I1/I4` 及 `H2-01/02` 15 条工作流步骤（先写测试并用 `collab.mjs lock-tests` 锁哈希）。
   - **推进内存 Store 换真库 SQL**：在表结构就绪模块上用 `@platform/db`（`pglite`/`bridge` + RLS）替换内存 `Map`，按正规 `M-*` 模块逐个交叉评审收口。
   - **可选续完 `PKG-26..29`**：快照保全于 `refs/eng/wip/CP-000111` 与 `.eng/runtime/wip-pkg26-29/`。
3. **诚实铁律**：未接真库/UI/真实外接或未过 `J2-04` 交叉评审的功能点严禁标 `verified`；沙盒替身保持 `in_progress`。

## 2026-11-27 · 历史交接存档（注：原 596 功能点状态标记偏宽，已于 2026-11-28 回调修正）

**Claude 恢复后直接接续 `FRZ-09`（Figma 设计与前端页面）及 `FRZ-04`（真库迁移合拢），无需任何额外提示。** 全平台非前端工程已分二十五批（`PKG-01..25`）全部通过 **70 步 `pnpm accept` 统一门禁**与 `pnpm launch:check` 九项上线核验，提交本地 Git `main`（未推送远端）。映射总表见 [BACKEND-DOMAIN-HANDOFF.md](docs/engineering/BACKEND-DOMAIN-HANDOFF.md)。

1. **Claude / Codex 恢复首步：**
   - **前端与 Figma（`FRZ-09`）**：运行 `node tools/eng/cli.mjs task show FRZ-09` 与 `figma show --json` 完成商户后台 Figma 稿及 `apps/admin`、`apps/www`、`apps/ops`、`packages/blocks` 界面（开写前经 `node tools/dev/mwg.mjs search` 查现代 Web 指南）；编辑器画布直接对接 `@platform/editor-engine`，官网直接消费 `@platform/marketing-funnel`，后台/运营台挂载 `@platform/api-server` 或 `@platform/local-server`。
   - **数据库合拢（`FRZ-04`）与持锁底座**：收口 `lead-f2fa22a5` 持锁的 `ENG-01`/`ENG-05`/`FRZ-03`/`FRZ-08`；所有者已确认 `FRZ-04` **41 条待定裁定全部按默认值执行**（可用 `@platform/migration-auditor` 一键核验 64 份迁移整合进度）。**警告**：`FRZ-04` 整合前**勿重启会自动迁移真实库的 `stack`**。
2. **已交付的 25 批非前端资产与全量追踪矩阵（新增 753 项 TDD 测试全绿，28 份 `locks-*-tests.json` 全部 `ok:true`；本轮 596 功能点中 108 项纯后端确定性功能点标 `verified`，488 项标 `implemented` 并挂齐代码/测试/证据）：**
   - **`PKG-01..13`**：`industry-packs`、`guards`（125 项）、`ai-gateway`（138 项）、`workflows`、`adapters`（含 50 并发钱包账本）、`tenancy`、`parser`、`catalog-facts`、`site-engine`、`crm-inquiries`、`trade-payments`、`growth-ops`、`orchestration`（`CH-1..CH-7` 七主链路端到端）及双池自动接力（`TR-000058..74`）。
   - **`PKG-14..25`**：`storefront-worker`、`api-server`、`renderer`（47 区块 + 6 主题 + CWV）、`oss-governance` + `infra/selfhosted/`、`db-repositories`（PGlite/Bridge 真库 RLS 仓储）、`scheduler`（8 大巡检）、`webhooks-and-channels`（`R-057` 脱敏压制守卫）、`launch-readiness`（9 项上线检查 + 20 家合成商户）、`editor-engine`（C3 无头编辑器状态机与排他锁 + `R-111`/`R-112`）、`marketing-funnel`（I7 官网双语自举与注册漏斗）、`migration-auditor`（64 份 SQL 只读静态审计）、`local-server`（零端口多主机全栈 Fetch 集群，`TR-000075..86`）。

## 2026-11-27 · 第一至六批交接存档

## 2026-11-27 · 早期三 AI 协同交接存档

## 2026-11-27 · Codex 给 Claude 的交接（历史详细摘要）

**收到“继续”后，从 FRZ-09 的 Figma 设计开始。** 先用 `node tools/eng/cli.mjs task show FRZ-09` 核对任务备注和验收条件，再用 `node tools/eng/cli.mjs figma show --json` 读最新设计账本。本次交接时账本没有已登记文件。到官方 Figma 查找可复用的项目文件和节点，确认项目确无设计稿后再新建。手动打开、恢复或在原会话提交消息，都可以从这里接手。

1. **健康接口测试已接入默认验收。** Codex 新增 `apps/admin/tests/health.test.ts`、`apps/admin/vitest.config.ts`，并更新 `apps/admin/package.json`、`apps/admin/tsconfig.json`、`pnpm-lock.yaml`。直接调用现有 GET 处理器，用数据库替身验证租户及公开角色成功时的 200、连接及查询分别失败时的 503。专项 4/4 通过，单独复测用 `pnpm --filter @platform/admin run test`。默认本地验收使用 PGlite，含 `test:admin` 的 20/20 步通过。[专项 TR-000047](.eng/evidence/TR-000047.log) · [统一验收 TR-000051](.eng/evidence/TR-000051.log)
2. **恢复证据已复核。** ENG-03 八个技能的文件、元数据及引用通过检查。ENG-04 的四个 Hook 在临时工程通过实测，事件日志受损时启动仍为只读。ENG-06 将新备份 `BK-20261127-184216` 恢复到新目录，619 条事件和 Git HEAD 一致，恢复目录的 `verify`、`recover`、`audit` 均通过。数据库当时未运行，备份与项目同盘。ENG-01 完成后再按流程处理三个工程里程碑，异盘备份仍由 B-003 跟踪。[技能 TR-000048](.eng/evidence/TR-000048.log) · [Hooks TR-000049](.eng/evidence/TR-000049.log) · [备份 TR-000050](.eng/evidence/TR-000050.log)
3. **FRZ-09 剩余交付。** 设计可先于 FRZ-03 推进。按第 4 节创建商户后台外壳和首页的桌面、移动 Frame、共用组件和设计变量。每批完成后，用 `figma upsert` 登记文件与节点链接、版本、对应代码和下一步。依赖满足后按稿实现 `apps/admin`，用同视口的 Figma 与浏览器截图对照验收。保留已有工作区；预览用单独的 `admin`，FRZ-04 整合前勿重启会自动迁移真实库的 `stack`。[FRZ-09 项目规则](CLAUDE.md#frz-09-商户后台设计与实现) · [开发记录](DEVELOPMENT.html) · [任务卡总览](任务进度/总览.html)

## 人工补充（2026-11-27）

- **Fable 额度用尽到 2026-11-29 13:00 PST**：子代理在 Workflow 里写 `model: 'claude-opus-5-5'`（CLAUDE.md 第 5 节）。被上限打断的 Workflow 用 `resumeFromRunId` 续跑。
- **FRZ-04 的迁移审完、集成之前不要重启服务栈**。`stack` 启动会把所有迁移应用到真实开发库。九组业务迁移和 SQL 断言已交齐，仍待跨域外键、角色授权整合与真库验收。单独预览后台使用 `admin` 配置。
- FRZ-05 已完成。FRZ-03 第六轮仍待独立复核与真库复验。第五轮真库全量结果位于 `.eng/runtime/review/frz03-r5-real.log`。FRZ-04 裁定草案位于 `.eng/runtime/review/frz04-rulings-draft.md`。
- FRZ-09 商户后台的正式视觉实现须以可编辑 Figma 稿为依据，设计和恢复流程见 `CLAUDE.md` 第 4 节。
- 规格裁定集中在 `docs/spec/rulings.md`；可复用的多 Agent 流程在 `.claude/workflows/`（`module-pipeline`、`independent-review`）。

<!-- eng:auto:start -->
## 当前交接状态（自动生成）

- 阶段：foundation；需求基线：V4.4（claude/方案/外贸AI建站平台-开发方案-V4.4.md）；架构版本：A1
- 最近检查点：CP-000114（2026-11-28T12:15:41.138Z）2026-11-28 全量596功能点源码复核校准（verified:9/implemented:111/in_progress:316/planned:160）与三AI免提示接手交接
- 数据库迁移版本：0006_login_roles.sql

### 进行中的任务

没有。

### 中断或失败、等待接续的任务

| ID | 标题 | 状态 | 原因 | 上一个 Agent | 分支 | worktree |
|---|---|---|---|---|---|---|
| ENG-01 | 工程状态系统 CLI（tools/eng）：事件日志、任务与锁、证据、检查点、恢复、备份 | 已中断 | stale_lock | lead-f2fa22a5 | — | — |
| ENG-05 | 开发服务栈与本机 PostgreSQL 18（Preview 通道） | 已中断 | stale_lock | lead-f2fa22a5 | — | — |
| FRZ-03 | 数据访问层与迁移器 packages/db（PG 与 PGlite 双驱动、带租户上下文的事务） | 已中断 | stale_lock | lead-f2fa22a5 | — | — |
| FRZ-08 | 质量门禁：类型检查、规范检查、测试、许可闸门、密钥与依赖扫描（J3、J5-02） | 已中断 | stale_lock | lead-f2fa22a5 | — | — |
| PKG-26 | 纯后端第二十六批：packages/storage-and-media（ARCHITECTURE §5.7 租户隔离对象存储、预签名上传下载、R-061 10GB配额、EXIF脱敏、C2PA清单与缓存队列键守卫） | 已中断 | stale_lock | gemini-pkg26 | — | — |
| PKG-27 | 纯后端第二十七批：packages/rpc-client（全业务域 35+ 过程扩展挂载与供 FRZ-09 前端零样板调用的类型安全 Admin/Ops RPC 客户端 SDK） | 已中断 | stale_lock | gemini-pkg27 | — | — |
| PKG-28 | 纯后端第二十八批：packages/transactional-docs（E1 可打印形式发票与报价单防XSS语义表格渲染、中英双语后台通知与 15 语种买家回执模板） | 已中断 | stale_lock | gemini-pkg28 | — | — |
| PKG-29 | 纯后端第二十九批：packages/perf-and-chaos（ARCHITECTURE §5.8 九系统跨租户隔离与 R-053 墓碑状态机、100并发钱包/编辑器竞态、乱序回调混沌与 PGlite 会话泄漏压测） | 已中断 | stale_lock | gemini-pkg29 | — | — |

### 未解决的阻塞项

| 编号 | 类型 | 事项 | 需要谁做什么 |
|---|---|---|---|
| B-001 | environment | 全局设置把子代理模型映射成了不存在的 deepseek-flash | 所有者删掉这五行（或改成账户里真实可用的模型）。这是全局配置，我不改。 |
| B-002 | owner_approval | 沙盒不允许监听和连接本机端口 | 可选：所有者在 Claude Code 设置里加 sandbox.network.allowLocalBinding: true（立即生效）。属于安全设置，我不改。不加也能继续，只是审批次数多。 |
| B-003 | owner_approval | 没有独立于项目磁盘的备份位置 | 所有者指定一个独立的备份位置（外接硬盘或另一块盘上的目录），并允许写入；之后用 project set --backup-dest 配置。 |
| B-004 | owner_approval | 九个自托管开源系统在本机无法拉起验证 | 所有者决定：是否批准安装 OrbStack（系统级安装）；是否提供一台内存 32 GB 以上的开发主机或云主机做集成验证。 |
| B-005 | external_credential | 产品推理用的模型接口密钥都还没有 | 所有者开通账号并提供密钥（填进 .env，不入库）。 |
| B-006 | external_credential | Cloudflare、云主机、域名都还没有 | 所有者开通 Cloudflare 与云主机账号，注册品牌域与中性的站点域（方案 §4.1）。 |
| B-007 | external_credential | 社媒聚合商、支付沙箱、视频模型接口都还没有 | 所有者开通账号并提供沙箱凭据。 |
| B-008 | external_credential | 发信、短信与消息渠道都还没有 | 所有者办理各项申请；批下来一项开一项。 |
| B-009 | external_review | 种子商户资料与评估集还没有 | 所有者提供经商户书面同意的资料；在此之前我用自己编写的合成资料做评估集。 |
| B-010 | external_review | 法律模板、兼职评审与渗透测试 | 所有者安排。系统侧我先放占位模板并标明未经法律审核。 |
| B-011 | owner_approval | 企业验证与制裁筛查的服务商未选型 | 所有者选定服务商并提供凭据；在此之前用沙盒适配器加人工审核队列。 |
| B-012 | owner_approval | 几条规格裁定会影响商业结果，请所有者确认（不阻塞开发） | 所有者逐条回复“同意”或给出改判；不回复则按现裁定执行 |
| B-013 | owner_approval | 可选：在项目设置里禁止用 npx 调用 modern-web-guidance | 所有者决定是否添加这两条 deny 规则（不加也不影响开发） |

### 推荐的下一批任务

没有就绪的任务。

### 恢复指令

新会话先运行 `node tools/eng/cli.mjs recover`（或使用 `project-recovery` 技能），按它给出的“下一步”继续。
<!-- eng:auto:end -->
