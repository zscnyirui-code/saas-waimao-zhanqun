# 会话交接

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的交接说明写在自动区之外。

## 2026-11-28 · 全量复核校准后闭环 PKG-26..33 八大批次与三 AI 免提示交接（真实总完成度约 36%–40%）

**任何会话（Claude / GPT Codex / Gemini）启动或收到“继续”时，无需所有者额外提示，直接按本节真实进度与角色分工接续开发。** 审计台账见 [FP-AUDIT-2026-11-28.md](docs/engineering/FP-AUDIT-2026-11-28.md)，追踪矩阵见 [TRACEABILITY.md](docs/TRACEABILITY.md)。

### 1. 当前真实开发进度（严守诚实口径，零虚标 `verified`）
- **本轮新增实质交付（`PKG-26..33`，新增 150 项锁定 TDD 测试全绿，全仓 `pnpm accept` 全绿）**：
  - **收口 `PKG-26..29`**：`storage-and-media`（租户对象存储预签名、10GB 配额、EXIF 脱敏、C2PA）、`rpc-client`（全域 44+ 过程挂载与 Admin/Ops SDK）、`transactional-docs`（中英形式发票与 15 语种买家回执）、`perf-and-chaos`（100 并发钱包、50 并发编辑器、40x 乱序回调、九系统隔离+`R-053` 墓碑与真 PGlite 36 次回滚零残留压测）。
  - **填平六大纯后端空心区（`PKG-30..33`）**：① `catalog-facts` 补齐 `B3-01..08` 企业品牌档案（数值同步事实与待同步页追踪、贸易条款预填报价、Logo 派生/WCAG 取色、7 组实拍相册）、`B4` 三级分类/装柜测算/价格到期降级/完整度门禁/带二维码规格书/版本栈、`B5` 6 档裁剪/前景哈希不变性/线上引用禁删；② `renderer` + `site-engine` 补齐 `C5-03` 双向 `hreflang`、`C9-01` OG 标签、`C10-02` 同意前零加载非阻断横幅、`C6-12` 增量构建、`C6-07/09/11` 预热+冒烟失败自动回滚+保留 10 版及 `C2` AI 建站规划器；③ `crm-inquiries` 补齐 `A6` 14 类事件六渠道时区免打扰（安全穿透）+15 分钟一次性签名短链、`D2-06` 内部备注、`D3` 双语回复/线程归并/WA 24h 窗/报价跟进、`D4` 域名聚合/黑名单隔离/买家 PII 一键级联擦除；④ `growth-ops` + `workflows` 补齐 `F2/F3` 四周滚动日历（14 天不重样、`<=30%` 促销、3 次重试溯源）、`G1-G4` 每日盐 UV/七步漏斗/30 天双轨归因/3 建议双语周报、`H2` `W1..W15` 15 条工作流全注册、`H6` 零差错升 L2 守卫及 `I4/I6` 毛利核算与四类半夜叫人告警路由。
- **596 个本轮功能点最新诚实账本分布**（真实总完成度由 ~28.5%–32.6% 提升至 **~36%–40%**）：
  - **`verified`：9 个（1.5%）**——仅正式完成交叉评审闭环的 `M-J2`；
  - **`implemented`：115 个（19.3%）**——含本轮新增 4 个纯静态编译闭环项（`C5-03`、`C6-12`、`C9-01`、`C10-02`）；
  - **`in_progress`：378 个（63.4%）**——纯后端核心逻辑与 TDD 测试已齐备（本轮由 `planned` 推进 66 项），仍待真库 SQL、`apps/admin` UI 或真实外部容器连通；
  - **`planned`：94 个（15.8%）**——主要为纯前端界面项、少量后端单点（`A1-06` 2FA、`H1-11` DB 触发器、`F4-01..06` 媒体合成、`I1` 运营台全景）及 15 个线下法务/选型条款。
- **三大剩余主瓶颈**：① **真库落表率仍低**（待 `FRZ-04` 合拢后切换至 PostgreSQL RLS 仓储）；② **后台前端界面 0%**（待 `FRZ-09` 实现，可直接调用 `@platform/rpc-client`）；③ **外部与九大容器真实连通 0/93**（受 `B-004..B-011` 约束）。

### 2. 三模型免提示直接接手分工（严格按 `task claim` 防冲突）
1. **Claude（`--actor claude`）优先接手**：① `recover` 后收口 `ENG-01`/`ENG-05`/`FRZ-03`/`FRZ-08`；② 合拢 `FRZ-04` 64 份数据库迁移（41 条裁定全按默认值，**合拢前勿重启自动迁移真库的 `stack`**）；③ 推进 `FRZ-09` Figma 出稿与 `apps/admin` 实现（直接复用 `@platform/rpc-client`）。
2. **GPT / Codex（`--actor codex`）与 Gemini（`--actor gemini`）优先接手**：① 补齐剩余纯后端单点（`A1-06/08` 2FA 与恢复码、`C8-07/09/13` 域名健康与 SPF/DKIM、`F4-01..06` 图文视频合成、`H1-17/19` 网关流式与错峰批处理、`I1/I2/I5/I6` 运营台队列与数据地图）；② 在就绪表上推进内存 Store 换真库 SQL 仓储并开展 `M-*` 模块级交叉评审。
3. **诚实铁律**：未接真库/UI/真实外接或未过 `J2-04` 交叉评审的功能点严禁标 `verified`。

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
- 最近检查点：CP-000123（2026-11-28T14:47:47.949Z）闭环交付 PKG-30..33 四大空心缺口批次并通过全仓 78/78 步统一验收门禁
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
