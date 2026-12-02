# 会话交接

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的交接说明写在自动区之外。

## 2026-12-02 · 所有者指示：暂停新 PKG 批次，先打通关键路径；交叉评审发现已修复，待 Codex 复评（PR #22）

- **方向**：所有 Agent 暂停新开 `PKG-*` 批次，任务一律从 `node tools/eng/cli.mjs next` 认领；`FRZ-09`（商户后台）由另一条 Claude 线推进。
- **本轮（claude，分支 `claude/project-thread-mt6ura`，PR #22）**：7 项 Gemini 实现的交叉评审全部 CHANGES_REQUESTED（报告见 `docs/engineering/reviews/`，含 2 条高级）。已修复并回到 passed：`FRZ-06`、`M-J5`、`M-J4`、`M-J3`、`M-I6`、`ENG-10`（独立测试锁定在 `locks-fix-*`，证据 TR-000160..171）。
- **下一步**：Codex 认领 `XR2-FRZ-06`、`XR2-M-J5`、`XR2-M-J4`、`XR2-M-J3`、`XR2-M-I6`、`XR2-ENG-10`，通过后原任务才可 completed；`XR-ENG-05`、`XR-ENG-17` 仍待非 Claude 评审。
- **阻塞**：`FIX-FRZ-07` 需云主机重跑（B-015）；`docs/ENVIRONMENT.md` 含云主机公网 IP（B-016）；`ENG-16` 等 `DEPLOY_SSH_KEY`；`FU-M-J4-BOOT` 等 FRZ-09。
- **如实口径**：J5-06/09/15、I6-01/03/04/07 已改回 in_progress；J3 门禁真实覆盖 7/60；适配器与隔离测试全是进程内 builtin/sandbox + PGlite。
- **禁忌**：`tools/eng/github/`、`.github/`、三批 `locks-eng15-*` 仅经所有者批准 PR 修改；严禁写入服务器口令与密钥；未接真库或 UI 的功能点禁标 `verified`；实现者不改锁定测试，旧测试需改时由独立测试作者执行并重锁；双池额度耗尽等重置、不换账号。
- 本区段保留所有者“暂停新 PKG 批次，先打通关键路径”指示直到撤销；严格控制在 15 行以内。

## 2026-11-28 · 全量复核校准后连续闭环 PKG-26..37 十二批次与三 AI 免提示交接（历史存档）

> **2026-11-29 更正**：本区段的“真实总完成度约 42%–46%”没有计算过程，也没有在 PKG-26..37 之后重审，已撤回；唯一的逐点审计 [FP-AUDIT](docs/engineering/FP-AUDIT-2026-11-28.md) 是 28.5%–32.6%，且写于 PKG-26..37 之前。“基线 28 张表 100% 接通”不准：`0001_init.sql` 有 36 张表，`db-repositories` 源码按静态检索有 35 张带 SQL 引用（`staff_account` 没有），逐表测试覆盖未核实。“三 AI 免提示直接接手”一节已被上方 11-29 所有者指示取代。

**任何会话（Claude / GPT Codex / Gemini）启动或收到“继续”时，无需所有者额外提示，直接按本节真实进度与角色分工接续开发。** 审计台账见 [FP-AUDIT-2026-11-28.md](docs/engineering/FP-AUDIT-2026-11-28.md)，追踪矩阵见 [TRACEABILITY.md](docs/TRACEABILITY.md)。

### 1. 当前真实开发进度（严守诚实口径，零虚标 `verified`）
- **本轮新增实质交付（`PKG-26..37` 共十二批，新增 240 项锁定 TDD 测试全绿，全仓 `pnpm accept` 78 步全绿）**：
  - **`PKG-26..29`**：`storage-and-media`（预签名、10GB 配额、EXIF 脱敏、C2PA）、`rpc-client`（44+ 过程挂载与 Admin/Ops SDK）、`transactional-docs`（中英形式发票与 15 语种买家回执）、`perf-and-chaos`（100 并发钱包、50 并发编辑器、40x 乱序回调、九系统隔离+`R-053` 墓碑与真 PGlite 36 次回滚零残留压测）。
  - **`PKG-30..33`（填平六大纯后端空心模块）**：`catalog-facts`（`B3` 企业品牌档案全集、`B4` 三级分类/装柜/价格到期降级/完整度门禁/带二维码规格书/版本栈、`B5` 6 档裁剪/前景哈希不变性/线上引用禁删）；`renderer`+`site-engine`（`C5-03` 双向 `hreflang`、`C9-01` OG 标签、`C10-02` 同意前零加载非阻断横幅、`C6-12` 增量构建、`C6-07/09/11` 预热+冒烟失败自动回滚+保留 10 版及 `C2` AI 建站器）；`crm-inquiries`（`A6` 14 类事件六渠道免打扰安全穿透+15 分钟一次性短链、`D2-06` 内部备注、`D3` 双语回复/线程归并/WA 24h 窗/报价跟进、`D4` 域名聚合/黑名单隔离/买家 PII 一键级联擦除）；`growth-ops`+`workflows`（`F2/F3` 四周滚动日历 14 天不重样+`<=30%` 促销+3 次重试溯源、`G1-G4` 每日盐 UV/七步漏斗/30 天双轨归因/3 建议双语周报、`H2` `W1..W15` 全量注册、`H6` 零差错升 L2 守卫、`I4/I6` 毛利与四类半夜叫人告警路由）。
  - **`PKG-34..37`（基线 28 张表 100% 真库 SQL 接通 + 安全合规全景）**：① `db-repositories` 在 `pglite`+`bridge` 双驱动与 `FORCE RLS` 上接通 `0001_init.sql` 其余全部 **20 张真实 PostgreSQL 数据表**（28/28 基线表全覆盖，实测复合外键、AI 图禁实拍 CHECK、营销独立子域 CHECK 与 `model_policy_pii_guard` 触发器）；② `tenancy` 实现地区信号与异地告警、RFC 6238 TOTP 2FA 防重放、10 个哈希恢复码+72h 所有者申诉冷却、邀请码、短信 OTP、提前 30 天涨价守卫、自动充值熔断与马/美税务电子发票；③ `ai-gateway`+`parser`+`site-engine` 实现请求超时流式切备、DeepSeek 错峰与 Batch 半价、新模型三步准入、境内同意台账、异步 OCR 状态机、多页补丁整批回退、域名健康与 SPF/DKIM/DMARC、词条反向扫描；④ `growth-ops` 实现四比例 SVG 卡片/多图轮播/15-30s 视频分镜与正版曲库白名单、运营台 360 全景/吉隆坡时区五队列/FeatureFlag/侵权反通知/数据地图/30天子处理方/72h泄露倒计时/`security.txt`、季度开源复查及 [五份安全响应 Runbooks](docs/engineering/runbooks/README.md)。
- **596 个本轮功能点最新诚实账本分布**（原写“真实总完成度提升至 42%–46%”，已撤回，见本区段开头更正）：
  - **`verified`：9 个（1.5%）** · **`implemented`：116 个（19.5%）** · **`in_progress`：420 个（70.5%）** · **`planned`：51 个（8.6%，由 160 项压降至 51 项，主要剩纯前端 UI 项与 15 项线下法务/选型条款）**。
- **三大剩余主瓶颈**：① `FRZ-04` 后续域迁移合拢（原写“基线 28 张表 100% 接通”，已更正，见本区段开头）；② `apps/admin` 后台前端界面（0%，待 `FRZ-09` 实现，可直接消费 `@platform/rpc-client`）；③ 外部凭据与九大有状态容器真实拉起（0/93，受 `B-004..B-011` 约束）。

### 2. 三模型免提示直接接手分工（严格按 `task claim` 防冲突）
1. **Claude（`--actor claude`）优先接手**：① `recover` 后收口 `ENG-01`/`ENG-05`/`FRZ-03`/`FRZ-08`；② 合拢 `FRZ-04` 64 份迁移（41 条裁定全按默认值，**合拢前勿重启自动迁移真库的 `stack`**）；③ 推进 `FRZ-09` Figma 出稿与 `apps/admin` 实现。
2. **GPT / Codex（`--actor codex`）与 Gemini（`--actor gemini`）优先接手**：① 将内存领域服务与 `@platform/db-repositories` 28 张真库 SQL 仓储做可切换注入适配；② 对已达标模块按 `J2-04` 开展正式 `M-*` 模块级交叉评审。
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
- 最近检查点：CP-000244（2026-12-02T23:09:08.564Z）恢复前保全未提交改动
- 数据库迁移版本：0970_events_and_audit.sql

### 进行中的任务

| ID | 标题 | 状态 | Agent | 分支 | worktree |
|---|---|---|---|---|---|
| FRZ-07 | 九个自托管开源系统的部署定义与最小验证（infra/） | 进行中 | claude |  |  |

### 中断或失败、等待接续的任务

没有。

### 未解决的阻塞项

| 编号 | 类型 | 事项 | 需要谁做什么 |
|---|---|---|---|
| B-002 | owner_approval | 沙盒不允许监听和连接本机端口 | 可选：所有者在 Claude Code 设置里加 sandbox.network.allowLocalBinding: true（立即生效）。属于安全设置，我不改。不加也能继续，只是审批次数多。 |
| B-003 | owner_approval | 没有独立于项目磁盘的备份位置 | 所有者指定一个独立的备份位置（外接硬盘或另一块盘上的目录），并允许写入；之后用 project set --backup-dest 配置。 |
| B-005 | external_credential | 产品推理用的模型接口密钥都还没有 | 所有者开通账号并提供密钥（填进 .env，不入库）。 |
| B-006 | external_credential | Cloudflare、云主机、域名都还没有 | 所有者开通 Cloudflare 与云主机账号，注册品牌域与中性的站点域（方案 §4.1）。 |
| B-007 | external_credential | 社媒聚合商、支付沙箱、视频模型接口都还没有 | 所有者开通账号并提供沙箱凭据。 |
| B-008 | external_credential | 发信、短信与消息渠道都还没有 | 所有者办理各项申请；批下来一项开一项。 |
| B-009 | external_review | 种子商户资料与评估集还没有 | 所有者提供经商户书面同意的资料；在此之前我用自己编写的合成资料做评估集。 |
| B-010 | external_review | 法律模板、兼职评审与渗透测试 | 所有者安排。系统侧我先放占位模板并标明未经法律审核。 |
| B-011 | owner_approval | 企业验证与制裁筛查的服务商未选型 | 所有者选定服务商并提供凭据；在此之前用沙盒适配器加人工审核队列。 |
| B-012 | owner_approval | 几条规格裁定会影响商业结果，请所有者确认（不阻塞开发） | 所有者逐条回复“同意”或给出改判；不回复则按现裁定执行 |
| B-013 | owner_approval | 可选：在项目设置里禁止用 npx 调用 modern-web-guidance | 所有者决定是否添加这两条 deny 规则（不加也不影响开发） |
| B-014 | external_review | 交叉评审没有第二个模型认领：4 个 XR 任务就绪未开始，PKG-01..37 没有登记 XR | 所有者按 docs/engineering/agents/owner-setup.md 开启 ENG-15 流水线（Codex/Gemini Action 在 PR 上评审），或让 Codex、Gemini 会话手动认领这 4 个 XR；再决定 PKG-01..37 是否补登 XR |
| B-015 | owner_approval | FRZ-07 自托管九系统验证需在所有者云主机重跑（XR-FRZ-07 六条中级） | 在云主机按修复后的 verify-stack.sh 与 drill-selfhosted.mjs 重跑并提交原始输出；或授权在无法实测的前提下先改脚本 |
| B-016 | owner_approval | docs/ENVIRONMENT.md 记有云主机公网 IP 与 root 密码登录方式 | 所有者决定：是否从文件中移除、是否关闭 root 密码登录与公网 22 端口、是否需要改写历史 |

### 推荐的下一批任务

| ID | 优先级 | 标题 | 验收条件 |
|---|---|---|---|
| FRZ-09 | P0 | 应用骨架：商户后台、官网、运营台、买家站点、渲染器；界面基础与中英文文案 | 各应用能启动；后台能登录到空首页；键盘可操作；中英文切换。Claude 通过官方 Figma MCP 自动创建商户后台外壳和首页的可编辑桌面、移动端设计稿，包含共用组件和设计变量，再按稿实现 apps/admin。验收须登记 Figma 文件与 Frame 链接、设计及令牌版本、代码路径，以及桌面和移动端截图对照结果。 |
| XR-ENG-05 | P0 | 交叉评审 ENG-05 开发服务栈、PostgreSQL 18.7 全量 72 迁移自动应用与强杀恢复演练（收口实测 gemini / 原实现 claude → 评审须为 codex 或非经手方） |  |
| XR-ENG-17 | P0 | 交叉评审 ENG-17 工位自驱 PR 策略检查（实现 claude → 评审须为 codex 或 gemini） | 按 docs/engineering/templates/cross-review.md 写 docs/engineering/reviews/ENG-17-cross-review.md 并通过 collab.mjs verify-review |
| XR2-FRZ-06 | P0 | 交叉评审 FIX-FRZ-06（修复 claude、原实现 gemini → 评审须为 codex）：适配器生产档位、支付状态机、停用拦截、会话令牌修复 | 按 docs/engineering/templates/cross-review.md 写 docs/engineering/reviews/FIX-FRZ-06-cross-review.md，核对 docs/engineering/reviews/FRZ-06-cross-review.md 全部高中级发现已修；范围 packages/adapters/src、packages/tenancy/src 及锁定清单 locks-fix-frz06-tests、locks-fix-frz06-prereview-tests；collab.mjs verify-review 通过 |
| XR2-M-J3 | P0 | 交叉评审 FIX-M-J3（修复 claude、原实现 gemini → 评审须为 codex）：覆盖判定、金字塔、模型评估与如实文案 | 按 docs/engineering/templates/cross-review.md 写 docs/engineering/reviews/FIX-M-J3-cross-review.md；范围 packages/launch-readiness/src/quality-gate-matrix.ts、两份锁定测试（含独立测试作者对原测试的修改）与 QUALITY-GATES-GUIDE.md；collab.mjs verify-review 通过 |
| XR2-M-J4 | P0 | 交叉评审 FIX-M-J4（修复 claude、原实现 gemini → 评审须为 codex）：金丝雀终态、SQL 词法检测、启动守卫 | 按 docs/engineering/templates/cross-review.md 写 docs/engineering/reviews/FIX-M-J4-cross-review.md，核对 docs/engineering/reviews/M-J4-cross-review.md 中级发现的修复；范围 packages/migration-auditor/src/env-and-release.ts、packages/local-server/src/cluster.ts 与锁定清单 locks-fix-m-j4-*；collab.mjs verify-review 通过 |
| XR2-M-J5 | P0 | 交叉评审 FIX-M-J5（修复 claude、原实现 gemini → 评审须为 codex）：requestId 归属、对账重试、删除复核、导出编排 | 按 docs/engineering/templates/cross-review.md 写 docs/engineering/reviews/FIX-M-J5-cross-review.md，核对 docs/engineering/reviews/M-J5-cross-review.md 高中级发现的修复与如实登记；范围 packages/oss-governance/src/db-governance.ts 与 locks-fix-m-j5-tests；collab.mjs verify-review 通过 |
| ENG-16 | P1 | 测试服务器自动部署：合并到 main 后经 GitHub Actions SSH 部署后台与数据库 | 所有者配好 DEPLOY_SSH_KEY 并运行 deploy-init 后，合并到 main 触发 deploy 流程全绿，服务器上 /api/health 返回 ok:true，经 nginx 带密码能打开后台 |
| XR2-M-I6 | P1 | 交叉评审 FIX-M-I6（修复 claude、原实现 gemini → 评审须为 codex）：日志脱敏、SSRF、上传检查 | 按 docs/engineering/templates/cross-review.md 写 docs/engineering/reviews/FIX-M-I6-cross-review.md；范围 packages/growth-ops/src/i6-security-observability.ts 与锁定清单 locks-fix-m-i6-*；collab.mjs verify-review 通过 |
| XR2-ENG-10 | P2 | 交叉评审 FIX-ENG-10（修复 claude、原实现 gemini → 评审须为 codex）：令牌哈希登记与漂移检测 | 按 docs/engineering/templates/cross-review.md 写 docs/engineering/reviews/FIX-ENG-10-cross-review.md；范围 tools/eng/lib/records.mjs、recover.mjs、tools/eng/tests/fix-eng10-token-drift.test.mjs；collab.mjs verify-review 通过 |

### 恢复指令

新会话先运行 `node tools/eng/cli.mjs recover`（或使用 `project-recovery` 技能），按它给出的“下一步”继续。
<!-- eng:auto:end -->
