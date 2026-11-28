# 会话交接

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的交接说明写在自动区之外。

## 2026-11-27 · 三 AI 协同交接（全平台 21 批后端、边缘网关、过程路由、静态渲染、真库仓储、定时调度与九项上线核验全部收官）

**Claude 恢复后直接接续 `FRZ-09`（Figma 设计与前端页面）及 `FRZ-04`（真库迁移合拢），无需任何额外口头铺垫。** 全平台非前端工程已分二十一批（`PKG-01..21`）全部通过 **62 步 `pnpm accept` 统一门禁**与 `pnpm launch:check` 九项上线核验，提交本地 Git `main`（未推送远端）。映射总表见 [BACKEND-DOMAIN-HANDOFF.md](docs/engineering/BACKEND-DOMAIN-HANDOFF.md)。

1. **Claude / Codex 恢复首步：**
   - **前端与 Figma（`FRZ-09`）**：运行 `node tools/eng/cli.mjs task show FRZ-09` 与 `figma show --json` 完成商户后台 Figma 稿与 `apps/admin`、`apps/www`、`apps/ops`、`packages/blocks` 界面；后台与运营台接口直接挂载 `@platform/api-server` 的 `handleAdminFetch` / `handleOpsFetch`（写前端前经 `node tools/dev/mwg.mjs search` 查现代 Web 指南）。
   - **数据库合拢（`FRZ-04`）与持锁底座**：收口 `lead-f2fa22a5` 持锁的 `ENG-01`/`ENG-05`/`FRZ-03`/`FRZ-08`；所有者已确认 `FRZ-04` **41 条待定裁定全部按默认值执行**（见 [FRZ04-AUDIT-AND-DECISIONS.md](docs/engineering/FRZ04-AUDIT-AND-DECISIONS.md)）。**警告**：`FRZ-04` 整合前**勿重启会自动迁移真实库的 `stack`**。
2. **已交付的 21 批纯后端与底座资产（累计新增 685 项独立 TDD 测试全绿，23 份 `locks-*-tests.json` 全部 `ok:true`）：**
   - **`PKG-01..06`**：`@platform/industry-packs`（B6，25 项）、`@platform/guards`（H5/F3/C6，124 项）、`@platform/ai-gateway`（H1/H3/H4，138 项）、`@platform/workflows`（H2/H6，22 项）、`@platform/adapters`（FRZ-06/A5/I4 适配器与 50 并发钱包账本，38 项）、`@platform/tenancy`（A1/A2/A4/CH-5，23 项）及双池/跨账号自动接力（`TR-000058..66`）。
   - **`PKG-07..13`**：`@platform/parser`（B1 脱宏防炸弹与五源导入，18 项）、`@platform/catalog-facts`（B2..B7 人类确认铁律/证书撤下/PIM/术语，21 项）、`@platform/site-engine`（C2..C10 边缘路由/防仿冒域名/JSON-LD，28 项）、`@platform/crm-inquiries`（A6/D1..D5 反垃圾/免邮保底/收件箱/AI披露客服，24 项）、`@platform/trade-payments`（E1..E4 人工必审报价/24h冷静期/10次重放幂等/2FA退款，21 项）、`@platform/growth-ops`（F1..G4/I1..I6 社媒计划/无Cookie归因/SHA-256审计链/SLO，22 项）、`@platform/orchestration`（A3/A7/H7 及 `CH-1..CH-7` 七主链路联调，27 项，`TR-000067..74`）。
   - **`PKG-14..21`**：`@platform/storefront-worker`（买家边缘 Fetch 网关与 Webhook，22 项）、`@platform/api-server`（后台/运营台强制权限过程路由，23 项）、`@platform/renderer`（C1 47 区块 + 6 套 WCAG 主题 + C7 静态快照编译与 CWV 审计，20 项）、`@platform/oss-governance` + `infra/selfhosted/`（J5 九系统 `@sha256` 编排与 CycloneDX SBOM，18 项）、`@platform/db-repositories`（PGlite/Bridge 真库 RLS 仓储，20 项）、`@platform/scheduler`（八大定时巡检守护，18 项）、`@platform/webhooks-and-channels`（`R-057` 脱敏压制守卫与投诉熔断，19 项）、`@platform/launch-readiness`（`pnpm launch:check` 九项上线核验与 20 家合成商户基准，14 项，`TR-000075..82`）。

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
- 最近检查点：CP-000089（2026-11-28T05:56:06.225Z）完成第18至21批核心交付（db-repositories/scheduler/webhooks-and-channels/launch-readiness）并通过全仓 62/62 pnpm accept 统一门禁
- 数据库迁移版本：0006_login_roles.sql

### 进行中的任务

| ID | 标题 | 状态 | Agent | 分支 | worktree |
|---|---|---|---|---|---|
| ENG-01 | 工程状态系统 CLI（tools/eng）：事件日志、任务与锁、证据、检查点、恢复、备份 | 进行中 | lead-f2fa22a5 |  |  |
| ENG-05 | 开发服务栈与本机 PostgreSQL 18（Preview 通道） | 进行中 | lead-f2fa22a5 |  |  |
| FRZ-03 | 数据访问层与迁移器 packages/db（PG 与 PGlite 双驱动、带租户上下文的事务） | 进行中 | lead-f2fa22a5 |  |  |
| FRZ-08 | 质量门禁：类型检查、规范检查、测试、许可闸门、密钥与依赖扫描（J3、J5-02） | 进行中 | lead-f2fa22a5 |  |  |

### 中断或失败、等待接续的任务

没有。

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
