# 会话交接

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的交接说明写在自动区之外。

## 2026-12-14 · 总控交接：P0 优先上线与 `agy1`/`swarm` 双 `carbon` 蜂群主攻

- **所有者指示**：“暂停新 PKG 批次，先打通关键路径”；2026-12-14 新裁定：**以优先上线跑通为准，严格按 `P0 > P1 > P2` 推进**，高难度攻坚交由 **`agy1`（切 `carbon` 蜂群模式）** 与 **`swarm`（本地 Mac `carbon` 蜂群）**，**`dot1`–`dot5` 收敛低难度收口**，指令经 `docs/engineering/agents/launch-directive.json` 随 `git pull` + `eng next/claim` 自动下发。
- **`agy1` 主攻（[手册](docs/engineering/agents/agy1-carbon-swarm-brief.md)）**：立即切 `carbon` 蜂群模式，优先攻克 **`LAUNCH-P0-ADMIN-CORE-WIRING`**（商户后台开通向导/商品与事实账本/发布台/收件箱与回复/报价收款接真库 API），P0 清零前禁接 P2/P3。
- **`swarm` 主攻（[手册](docs/engineering/agents/gemini-swarm-brief.md)）**：保持 `carbon` 蜂群模式，按序攻克 **`LAUNCH-P0-INQUIRY-WORKER-PG`**（Worker 询盘直连真库）、**`LAUNCH-P0-PUBLISH-ATOMIC-EDGE`**（发布 DB 与边缘上传原子闭环）、**`LAUNCH-P0-TESTSERVER-STOREFRONT`** 与 **`LAUNCH-REAL-PG-E2E`**，P0 清零前禁接 P2/P3。
- **`dot1`–`dot5` 收敛（[手册](docs/engineering/agents/dot-fleet-briefs.md)）**：聚焦低难度小修与草稿收尾；`dot5` 停止批量新建非 P0 碎登记（新边缘问题一律标 `P2`），每个 Dot 在跑正式 PR ≤ 2 个。
- **进度与底线**：实时进度见 `node tools/eng/cli.mjs status` 与 [TRACEABILITY.md](docs/TRACEABILITY.md)，最新断链见 [LAUNCH-GAP-2026-12-14-POSTFED408D8.md](docs/engineering/LAUNCH-GAP-2026-12-14-POSTFED408D8.md)；只走分支+PR+`.eng/inbox/`，见开放 `agents:stop` 即停，未接真库/UI 禁标 `verified`，双池耗尽等重置不换账号。

## 历史交接存档（以下保留原文，旧状态不作当前验收依据）

## 2026-12-02 · 所有者指示：暂停新 PKG 批次，先打通关键路径；多模型协作改走 GitHub 原生（ENG-15）

- **方向**：所有 Agent 暂停新开 `PKG-*` 批次，不再在内存 Store 上扩功能；任务一律从 `node tools/eng/cli.mjs next` 认领（所有者已指定由 Claude 接手页面设计，`FRZ-09` 已就绪；Gemini 已打通全部纯后端与容器基础设施关键路径）。
- **关键路径**：`FRZ-04`、`FRZ-08`、`ENG-12`、`ENG-13`、`ENG-15` 五项交叉评审已闭环；纯后端与基础设施关键路径 `FRZ-06`（`TR-000144`）、`M-J5`（`TR-000146`）、`M-I6`（`TR-000147`）、`M-J3`（`TR-000148`）、`ENG-05`（`TR-000149`）、`M-J4`（`TR-000150`）、`FRZ-07`（云主机拉起全部 9 个 `@sha256` 真实容器并完成建租户/动作/按租户删除隔离验证，`TR-000151`，已解除 `B-004`）已全部通过并登记对应 `XR-*`，中断任务归零。
- **FRZ-09（已完成：`XR-FRZ-09` 评审通过，低级余项 `FU-FRZ-09-A`，PR #19）**：后台本机登录→空首页、`apps/www`、`apps/ops` 骨架、买家站点与渲染器本机启动已实现（`TR-000153`），Figma 空状态稿 D01b、M01b 与浏览器截图对照见 [evidence/frz-09](docs/engineering/evidence/frz-09/README.md)；健康检查改用 `app_auth` 探库（修测试服务器 503）。**未在真库验证**；未设 `APP_PROFILE` 时本机登录默认开放，生产部署须设档位（待所有者裁定）。`XR-FRZ-09` 已评审通过（低级余项 `FU-FRZ-09-A`），FRZ-09 已标 completed。**FRZ-06 评审发现已由 `FIX-FRZ-06` 修复**（[报告与修复记录](docs/engineering/reviews/FRZ-06-cross-review.md)），`XR-FIX-FRZ-06` 已评审：要求修改（未设 `APP_PROFILE` 仍可用公开种子伪造回调，修复走 `FIX-FRZ-06-B`，默认档位待所有者裁定 B-017）；SUCCEEDED 回调必须带金额已由 `FIX-FRZ-06-AMT` 落实（PR #34）。**M-J3 已被交叉评审退回**（门禁四层恒真或自报，[报告](docs/engineering/reviews/M-J3-cross-review.md)），修复走 `FIX-M-J3`。**M-J4 同样被退回**（金丝雀与启动守卫，[报告](docs/engineering/reviews/M-J4-cross-review.md)），修复走 `FIX-M-J4`。**M-J5 评审发现已由 `FIX-M-J5` 修复**（PR #30，PGlite，未在真库验证），`XR-FIX-M-J5` 已评审：两条高危已修，新发现停用可被开户绕过（中 2），修复走 `FIX-M-J5-F`；导出（`FIX-M-J5-B`）与保留期清理（`FIX-M-J5-D`）已通过（PR #31，PGlite），待 `XR-FIX-M-J5-B`、`XR-FIX-M-J5-D`；14 天闸门用有来源的发布时间（`FIX-M-J5-E`）在分支 `claude/project-thread-0zpn2c` 上做，因改锁定旧测试将单独开 PR 等所有者贴 `agents:manual`；低级余项走 `FIX-M-J5-C`。**M-I6 评审发现已由 `FIX-M-I6` 修复**（PR #32），待 `XR-FIX-M-I6`；供应链扫描进 CI 走 `FIX-M-I6-CI`（需所有者批准改 `.github/`），低级项已由 `FIX-M-I6-B` 修复（PR #33，待 `XR-FIX-M-I6-B`），Webhook 默认解析复核、固定 IP fetch 与 PDF 对象流余项走 `FIX-M-I6-C`。其余 `XR-ENG-05`、`XR-FRZ-07`、`XR-ENG-10` 待 `claude` 或 `codex` 审。
- **买家站组件化（PR #41，接续 #14）**：`C1-VAR`（区块 `_variant`）与 `DSN-BLK`（Figma 组件库 96:266、模板 112:254、编辑器 116:254、动效 127:254）已通过，待 `XR-C1-VAR`；其后 `C1-BLK2` 补区块与变体样式、`C3-PUCK` 接编辑器。
- **Claude 评审线与自托管加固（PR #74 已通过）**：`FIX-IMG-CVE`（9 镜像升级满 14 天最新 `@sha256`）与 `FIX-FRZ-07`（F1–F6/F11 加固与原始运行证据防伪造门禁）已在云主机 9/9 实测通过并解除 `B-015`（`TR-000248..249`，待 `XR-FIX-IMG-CVE`、`XR-FIX-FRZ-07`）；B-016 为 `docs/ENVIRONMENT.md` 中的云主机公网 IP；J3 门禁真实覆盖 7/60。
- **门禁加固（`FIX-ENG-19` 已通过，`TR-000252`，解除 `B-018`，待 `XR-FIX-ENG-19`）**：已落地真实合并树防交叉合并、`CODEOWNERS` 与策略保护包管理器配置、XR 路径/台账/agent 独立性及 `verify:locked-tests` 必过步骤；`FIX-ENG-18` 已合入待 `XR-FIX-ENG-18`。
- **领取防撞车（ENG-18，PR #37，已通过，待 `XR-ENG-18`）**：`task claim` 先在远端 `eng-claims` 分支原子登记，`next` 去掉别的分支已领取或已开 PR 的任务；领到后立刻开标题含 `[任务ID]` 的草稿 PR。规则见 [ENG-STATE-SPEC §5.1](docs/engineering/ENG-STATE-SPEC.md)。
- **PR #34 与 #33 评审闭环（`XR-FIX-FRZ-06-AMT`、`XR-FIX-M-I6-B`、`XR-FIX-M-I6-DNS`、`XR-FIX-M-I6-CI` 全部 `APPROVED` 已完成，`TR-000222..225`）**：4 个原任务均已闭环标 `completed`；Trivy 报出上游镜像严重漏洞走 `FIX-IMG-CVE`，低级余项补充至 `FIX-FRZ-06-AMT-B`、`FIX-M-I6-DNS-B`、`FIX-M-I6-CI-B`。
- **ENG-16 测试服务器自动部署加固（`FIX-ENG-16` 已通过，`TR-000253`，待 `XR-FIX-ENG-16`）**：已落地 `test-server`/`test-server-init` Environment 分离与独立初始化密钥、移除 `sudo npm`、`server-init.sh` 写入 `0440` 最小 sudoers、503 失败关闭、`mktemp` 防抢占及 `check-deploy-run.mjs` 提交核对（服务器 sudoers 刷新与 GitHub Environment 建组待所有者在服务端/仓库设置落位）。
- **FIX-M-I6-C-R2（已通过，`TR-000250`，待 `XR-FIX-M-I6-C-R2`）**：已完整修复 `XR-FIX-M-I6-C`（[报告](docs/engineering/reviews/FIX-M-I6-C-cross-review.md)）全部 F1–F7（PDF 预测器预算前置防 OOM、残行与十六进制还原、防 `%` 吞噬、`/DecodeParms` 嵌套字典/数组/未闭合、`/Fl` 失败关闭及 `fetchPublicUrlPinned` 16 字节 IPv4/IPv6 规范化比对），架构彻底规范化归 `FU-M-I6-PDF-NORMALIZE`。
- **多模型协作（ENG-15，已完成）**：规格 [AGENTS-ON-GITHUB.md](docs/engineering/AGENTS-ON-GITHUB.md)，开通步骤 [owner-setup.md](docs/engineering/agents/owner-setup.md)；设 `AGENTS_ENABLED=1` 前流水线不自动运行。
- **本机真库与云主机容器栈**：本机 `.data/pg` PostgreSQL 18.7 已应用全量 72 份迁移（最新 `0970_events_and_audit.sql`）；云主机（31 GiB，Docker 29.10.1）已完成 9 大开源系统真实容器验收（[verification-report.json](infra/selfhosted/verification-report.json)）。
- **禁忌**：`tools/eng/github/`、`.github/`、三批 `locks-eng15-*` 仅经所有者批准 PR 修改；严禁向任何仓库文件或日志写入服务器口令与密钥；未接真库或 UI 的功能点禁标 `verified`；双池额度耗尽等重置、不换账号（所有者 2026-11-29 裁定）。
- **进度与评审**：数字只引用 `node tools/eng/cli.mjs status` 与 [TRACEABILITY.md](docs/TRACEABILITY.md)（见 [一致性修正](任务进度/已完成/2026-11-29-进度记录与代码一致性修正.html)）；就绪 `XR-*` 优先由非实现方认领。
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
- 最近检查点：CP-000386（2026-12-13T01:21:01.160Z）ENG-22 同步 #348 后重放台账，119/119 验收测试通过（TR-000290），待 XR-ENG-22 独立交叉评审
- 数据库迁移版本：0970_events_and_audit.sql

### 进行中的任务

| ID | 标题 | 状态 | Agent | 分支 | worktree |
|---|---|---|---|---|---|
| A6-MAIL-SUBJECT-LOCALE | 邮件通知使用已渲染的本地化标题（PR #220 补登） | 测试中 | dot-native-a6-mail-subject |  |  |
| B2-FACT-USAGE-SQL | 记录报价、回复、帖子对事实的引用（PR #125 补登） | 测试中 | codex-b2 |  |  |
| B3-BRAND-VOICE-PG | 企业品牌语气 PostgreSQL 仓储（PR #124 补登） | 进行中 | codex-b3 |  |  |
| B3-COMPANY-STORY-REVIEW-READ | 商户读取企业故事及确认时间（PR #237 补登） | 进行中 | dot-native-b3-story-read |  |  |
| B3-COMPANY-WARRANTY-AFTER-SALES-PG | 原子保存质保与售后条款（PR #242 补登） | 进行中 | dot-native-b3-warranty-after-sales |  |  |
| D2-AUTO-ASSIGN-SQL | PostgreSQL 收件箱自动分配（PR #126 补登） | 进行中 | codex-d2 |  |  |
| D2-RETENTION-PREVIEW | 查看待清理询盘（只读）（PR #131 补登） | 进行中 | codex-d2-retention |  |  |
| FIX-A6-CHANNEL-FALLBACK | 渠道传输异常时继续通知降级（PR #123 补登） | 进行中 | codex-a6 |  |  |
| FIX-G4-03-EVIDENCE | 周报数据不足时不编造建议（PR #127 补登） | 进行中 | codex-g4 |  |  |
| FIX-M-J5-E | J5-05 14 天闸门改用有来源的上游发布时间、锁定时间由数据库记录（需要 9 个上游版本的发布页与发布时间） | 进行中 | claude-0zpn2c-v |  |  |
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
| B-016 | owner_approval | docs/ENVIRONMENT.md 记有云主机公网 IP 与 root 密码登录方式 | 所有者决定是否移除、是否关闭 root 密码登录与公网 22 端口 |
| B-017 | owner_approval | 未设置 APP_PROFILE 时的默认档位：继续按 local，还是部署入口失败关闭 | 所有者裁定；不回复则按评审建议执行：Workers、local-server 集群与后台生产构建在 NODE_ENV=production 且未设 APP_PROFILE 时拒绝启动，单测与开发服务仍默认 local |
| B-024 | owner_approval | 测试服挂载 waimao-storefront.service 触发锁定测试与 deploy-init 门禁待所有者裁定 | 请所有者确认并处理：1）是否授权调整并重锁 fix-eng16-deploy-hardening.test.mjs（及按需调整 eng-deploy-workflow-receipt.test.mjs）以放行 waimao-storefront.service；2）确认测试服买家站点 nginx 暴露方式（独立端口或按 Host 路由，且不加后台 auth_basic）；3）待挂载 PR 合入后在 GitHub Actions 运行一次 deploy-init（输入 init）升级服务器至 INIT_VERSION=5。 |
| B-025 | owner_approval | 远端 eng-claim-v2 有一条已合并任务引用树异常导致 eng next 报 claims_corrupt | 请所有者核实后在 GitHub 远端清理或重置已合并任务 XR-A6-INQUIRY-ESCALATION-THRESHOLDS-PG 的异常引用 refs/heads/eng-claim-v2/07c6d32b3ec9c3472a0419f03a5fa1bbac3e3c63880e31751eb3ef3fe159a1d4，并检查 eng-claim-v2-active 锚点（60b978a8）避免连接器后续再产生带整仓目录的租约提交。 |

### 推荐的下一批任务

| ID | 优先级 | 标题 | 验收条件 |
|---|---|---|---|
| ADM-EDITOR-PUBLISH-PAGE-REVISION-GUARD | P0 | 编辑器发布准备必须匹配当前页面与已保存草稿版本 | 独立的后台发布输入边界：准备候选之前，在现有可信成员会话与权限内，核对当前授权的站点、页面、语言和预期已保存草稿版本；不可确认、页面不受支持、草稿已更新或跨站时明确拒绝，不改为发布首页或当前最新版本，也不创建候选或改变既有指针。独立先锁合成验收，再覆盖有效当前页、缺失、异站、并发保存、过期版本；对可验证失败不产生数据库发布状态。只修准备边界，不替代 #1052 多语快照、#1046 到期规则、#1050 署名验收或 #980 买家同版发布，不改旧锁、权限、部署或生产。 |
| ADM-EDITOR-PUBLISH-RELEASE | P0 | 修复后台编辑器发布按钮未真实落库 | 保留 publishAction 预检行为不破坏既有锁定测试；新增 publishReleaseAction 校验通过后调用 publishSiteReleaseInDb 落库并推进 LIVE；编辑器发布按钮接入 publishReleaseAction 并展示双语状态反馈（发布中/发布成功含版本号/质检未通过/冲突/无站点/失败）。 |
| ADM-MOBILE-INQUIRY-DETAIL | P0 | 手机端 M02 真实询盘列表与 M03 询盘详情/双语回复/原生弹层认领（UI-MB-02） | M02 复用真实 GET /api/merchant/inquiries（支持分类筛选 Tab、分页、加载/空/出错三态与手动刷新、失败或 403 不伪造 0 条、卡片跳转 /inquiries/[id] 且 100% 兼容既有 /inquiries 锁测）；新增 M03 /inquiries/[inquiryId] 详情页复用 GET 详情、POST .../assign（原生 <dialog> 底部操作弹层分给自己）、PUT .../reply-draft（生成/保存双语草稿与 RM24 待确认商业条款拦截）、POST .../reply-send（诚实 SANDBOX_QUEUE 回执、403 隐藏发送保稿、失败保留草稿并 role=alert）；中英双语零泄漏、Tokens v2、>=44px 触控目标、390px/1440px Playwright 实测零报错零溢出。 |
| C6-PUBLISH-FACT-EXPIRY-UTC | P0 | 让数据库发布质检与编辑器使用同一 UTC 事实到期规则 | 用主线 #911 及 #206 复核编辑器和数据库发布对已确认事实采用同一到期日：UTC 的 valid_until 当天起不可用；保留未设置到期日、事实状态与租户隔离规则。只做追加迁移修正受控发布函数，不改已进入测试环境的 1012 或旧锁，不扩授权、角色、search_path、调用范围、审计或发布状态顺序。独立事前锁用隔离合成 PostgreSQL 样例核对昨日、UTC 当天、明日、无到期日及不同时区会话；过期应保留 FAILED 和阻断质检，原现行版本与数据库路由不变；正常候选行为及权限断言保留。与 C6-PUBLISH-EXPIRY-ACCEPT-DOT5 的既有买家回归验收分开。不接发布按钮、产物存储、KV、生产主机、供应商或真实业务数据，不宣称 R-106 端到端已实现。 |
| DEPLOY-AUTOMERGE-HANDOFF-TEST | P0 | 接通自动合并后主线版本的受控测试服部署触发 | 由总控处理受保护工作流。用离线合成事件证明同一主线 SHA 经同提交双绿后只移交一次测试服部署，重复、失败、非主线、停工均不下发；保留环境保护与位置权限，不提供新凭据、不直推或执行真实部署。 |
| ENG-23 | P0 | 防停工自愈层：PR 自动同步主线、失败诊断评论、24h 停滞标记与 Dot 熔断切轨规程 | 1. healer.mjs 规划无冲突落后 PR 自动同步、冲突/失败去重诊断评论、24h 停滞草稿自动标 agents:stale-takeover 及恢复摘标；2. agents-pr-healer.yml 在 main 上事件驱动加 30 分钟巡检运行且遵守急停；3. dot-fleet-briefs.md 更新 2 次熔断切轨铁律与 .eng/inbox/ 主循环；4. 独立锁定测试全绿 |
| ENG-24 | P0 | 制定 Mac Gemini App (carbon) 蜂群与服务器隔离工作区协同上线手册 | 1. 新增 docs/engineering/agents/gemini-swarm-brief.md，完整规定服务器 /home/agents/swarm-worktrees 与独立测试库隔离、Git-v2 领取、.eng/inbox/ 分片、CI 并发节流阀及冲刺上线四条主攻赛道；2. 在 dot-fleet-briefs.md 补充三层协同边界指引且不破坏现有 5 Dot 循环；3. 通过分片台账与双门禁合入主线 |
| ENG-25 | P0 | Git 自动下发上线作战令（agy1/swarm 双 carbon 蜂群主攻 P0、dot1-5 收敛低难度） | 1. docs/engineering/agents/launch-directive.json + tools/eng/lib/directive.mjs 接入 cli.mjs 的 next/task claim/status/recover，各工位拉取 main 领取任务时自动下发最新作战令与 P0 优先级纠偏告警；2. 无指令文件时保持 100% 向后兼容；3. 新增 agy1-carbon-swarm-brief.md 并更新 gemini-swarm-brief.md、dot-fleet-briefs.md 与 HANDOVER.md 顶部区段（<=15行）；4. 登记 4 个上线必杀 P0 战役任务，锁定测试全绿。 |
| ENG-25-AGY2-UI-DIRECTIVE | P0 | 新增无限额度 UI 前端总攻工位 agy2 的作战令、上岗手册与 ENG-25 档位 A 门禁路由 | 1. 新增 docs/engineering/agents/agy2-ui-frontend-brief.md，明确 agy2 专属 UI 战场（apps/www、apps/ops、apps/admin 页面与组件、apps/renderer 样式/Playwright 视觉验收）与 agy1/swarm/dot4 的防撞车红线；2. docs/engineering/agents/launch-directive.json 增加 roles.agy2 并同步更新 agy1/swarm/dot/general 边界说明；3. tools/eng/lib/directive.mjs 识别 agy2 角色并接入专属横幅、优先级纠偏与 ENG-25 档位 A P0 硬门禁；4. 新增并锁定 tools/eng/tests/eng25-agy2-ui-directive.test.mjs，全部既有 ENG-25 测试与离线门禁全绿。 |
| FIX-AUTOMERGE-CONCURRENCY-CATCHUP | P0 | 修复 agents-automerge 并发队列取消导致双绿 PR 滞留的 GraphQL 补合机制 | 1. automerge.mjs 新增纯函数 selectCatchupPrNumbersFromGraphql，从 GraphQL Open PR 快照中 fail-closed 筛选非草稿、同仓、无暂停标签、非冲突且 agents-policy 与 agents-ci 最新检查均 COMPLETED/SUCCESS 的滞留 PR；2. cli.mjs 新增 automerge-catchup 子命令：停机急停严格校验后仅发 1 次 GraphQL 查询，无滞留 PR 时零额外 REST 调用，有滞留 PR 时按严格 REST 鉴权（authenticRunsForSpec + evaluateAutomerge）最多补合指定上限个 PR；3. agents-automerge.yml 在 workflow_run 路径追加 automerge-catchup 步骤，并在原有 inbox-rollup 前统一合并所有已合入分片；4. 全部新锁测与 pnpm test:eng / test:gates / lint / gate:secrets 通过 |

### 恢复指令

新会话先运行 `node tools/eng/cli.mjs recover`（或使用 `project-recovery` 技能），按它给出的“下一步”继续。
<!-- eng:auto:end -->
