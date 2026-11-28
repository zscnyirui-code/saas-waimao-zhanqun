# 验收

这份文件回答三个问题：按什么验收、现在验到哪了、哪些没法在本机验。每一项都写明**证据在哪里**；没有证据的写“未验证”，不写“应该可以”。
功能点一级的明细由工程状态生成：`docs/TRACEABILITY.md`（需求追踪矩阵）、`PROGRESS.md`（证据清单）。本文件是人读的汇总，与它们不一致时以它们为准。

更新时间：2026-11-27（工程底座阶段）

## 1. 按什么验收

| 层 | 标准的出处 | 怎么判定 |
|---|---|---|
| 恢复能力 | 《强制工程规范：开发中断、断点续传及自主恢复机制》的十二项恢复验收 | 独立 Agent 写的自动化测试，加真实项目上的演练 |
| 工程底座 | 方案 §8.2“冻结接口”各项 | 各任务的验收条目，有测试证据 |
| 模块 | 60 张模块卡的“验收”一栏与“完成的定义” | 每个功能点有测试；有跨租户测试；独立审查通过 |
| 主链路 | 方案 §8.3 的七条端到端链路 | 用内置浏览器对着本机服务栈走通，留截图或页面文本 |
| 上线检查 | 方案 §8.4 的九项检查 | 一键脚本逐项给出结果 |
| 首期指标 | 方案 §9 的 22 项指标 | 多数要真实商户和真实流量，本机只能验其中用测试集能量的 |

## 2. 现在验到哪了

### 2.1 恢复能力（十二项）

自动化测试编号以 [恢复验收测试](tools/eng/tests/recovery-acceptance.test.mjs) 为准。历史专项复测 35 项通过（[TR-000011](.eng/evidence/TR-000011.log)）。

| 编号 | 自动化场景 |
|---|---|
| R01 | 正常结束会话后的恢复 |
| R02 | 新会话读取项目状态 |
| R03 | 模拟上下文丢失 |
| R04 | Agent 中断后的任务接管 |
| R05 | 存在未提交代码时的安全恢复 |
| R06 | 本地服务停止后的恢复 |
| R07 | 开发环境丢失后的恢复 |
| R08 | 数据库迁移状态检查 |
| R09 | 损坏状态文件的恢复 |
| R10 | Git 检查点恢复 |
| R11 | 本地备份恢复 |
| R12 | Figma 设计状态重新识别（登记及提示回到 Figma 复核） |

工程状态系统的任务流转、并发、需求与证据、检查点与备份、文档生成与核对均有自动化测试。ENG-01 的一轮六文件复测共 275 项通过（[TR-000034](.eng/evidence/TR-000034.log)）。

**真实项目演练记录**

- 上下文压缩前自动保存了检查点。原会话还记录了恢复接续、Agent 中断后的任务接管、损坏日志从 Git 修复，以及 Git 检查点恢复到新目录。
- 本地 PostgreSQL 进程被终止后，监管进程重新启动数据库，已提交的数据仍在。[TR-000020](.eng/evidence/TR-000020.log)
- 项目备份恢复到新目录，事件日志 569 条一致，工程状态校验与恢复均通过。数据库导出到临时库的逐表核对另有部署演练记录。[TR-000030](.eng/evidence/TR-000030.log) · [部署演练](docs/DEPLOYMENT.md#15-已经实际验证过的)
- 2026-11-27 复核了八个恢复技能的元数据和引用。四个会话 Hook 在临时项目里通过实测，包括事件日志损坏时只读启动，以及三种保存检查点的触发条件。[ENG-03 复测](.eng/evidence/TR-000048.log) · [ENG-04 复测](.eng/evidence/TR-000049.log)
- 同日将新备份 `BK-20261127-184216` 恢复到独立临时目录。619 条工程事件与备份时一致，Git 检出 359 个受版本控制的文件，恢复目录的 `verify`、`recover`、`audit` 全部通过。本次备份与项目同盘，数据库当时未运行，备份仅覆盖 Git、工作区与工程状态。三个工程里程碑仍待 ENG-01 完成。[ENG-06 演练](.eng/evidence/TR-000050.log)
- Claude Desktop 重启、整机重启、额度恢复、外部适配器幂等，以及用真实 Figma 文件恢复设计，暂无项目演练证据。

### 2.2 工程底座

| 任务 | 内容 | 状态 | 证据 |
|---|---|---|---|
| FRZ-01 | 单仓骨架与工具链 | 完成 | 检查点 CP-000001 |
| FRZ-02 | 规格导入与需求追踪（647 个功能点，本轮 596 个） | 完成 | `docs/TRACEABILITY.md` |
| FRZ-03 | 数据访问层与迁移器 | 进行中，真实库全量验证待收尾 | 第四轮基线复测中，PGlite 与内存桥共 135 项通过、3 项跳过（[TR-000042](.eng/evidence/TR-000042.log)）。真实 PostgreSQL 18 有 95 项通过、2 项跳过（[TR-000041](.eng/evidence/TR-000041.log)）。数据库包类型检查通过（[TR-000043](.eng/evidence/TR-000043.log)） |
| FRZ-04 | 全量建表（约 150 张表） | 九组 58 份业务迁移及对应断言已落盘；108 条裁定（含 41 条复核项）已获所有者全部按默认值确认，待跨域外键整合与真实 PostgreSQL 全量验证 | [迁移目录](packages/db/migrations/) · [SQL 断言](packages/db/tests/sql/) · [审计与裁定清单](docs/engineering/FRZ04-AUDIT-AND-DECISIONS.md) |
| FRZ-05 | 共享结构（权限矩阵、状态机、金额、事实、事件、站点配置） | 完成 | core 1123 项、sitespec 1481 项、i18n 7 项及三包类型检查通过（TR-000035 至 TR-000040），检查点 CP-000022。34 条规格裁定见 [裁定记录](docs/spec/rulings.md) |
| FRZ-06 | 外部系统的适配器接口 | 本地契约与 `builtin`/`sandbox` 实现已落地（`PKG-03`），待与真库 `FRZ-04` 联调后收口 | `@platform/adapters` 38 项独立验收测试通过（[TR-000062](.eng/evidence/TR-000062.log)、[TR-000065](.eng/evidence/TR-000065.log)），覆盖 `production` 禁入、零卡号拦截、Webhook 验签与 10 次重放幂等、跨系统级联清除与并发钱包账本 |
| FRZ-07 | 九个开源系统的部署与最小验证 | 九个系统的 `@sha256` 摘要锁定编排定义（[`infra/selfhosted/`](infra/selfhosted/docker-compose.selfhosted.yml)）、出网白名单、密钥隔离、排除 `enterprise` 审计与 CycloneDX 1.5 SBOM 生成器已落地（`PKG-17`，[TR-000075](.eng/evidence/TR-000075.log)）；**真实容器拉起在本机做不了**（无容器运行时，见 `B-004`） | [治理审计证据](.eng/evidence/TR-000075.log) |
| FRZ-08 | 质量门禁 | 已实现，任务进行中 | 许可闸门与密钥扫描的历史复测见 [TR-000019](.eng/evidence/TR-000019.log)，依赖漏洞历史扫描见 [TR-000018](.eng/evidence/TR-000018.log)。统一验收结果以本机最新报告为准 |
| FRZ-09 | 五个应用的骨架 | 商户后台健康探针、买家边缘网关（`apps/storefront-worker`）、静态站点编译器（`apps/renderer`）及后台/运营台纯后端过程路由器（`packages/api-server`）均已实现；商户后台 Figma 与前端页面待完成 | `storefront-worker` 22 项（[TR-000076](.eng/evidence/TR-000076.log)）、`api-server` 23 项（[TR-000077](.eng/evidence/TR-000077.log)）、`renderer` 20 项（[TR-000078](.eng/evidence/TR-000078.log)）。商户后台正式视觉验收须有可编辑 Figma 稿及截图对照，见 [项目规则](CLAUDE.md#frz-09-商户后台设计与实现) |

2026-11-27 修正工程状态测试的样例需求关联后，默认本地验收通过 19/19 步。同日新增商户后台健康接口测试后，默认验收通过 **20/20** 步，包括 `test:admin` 的 4 个用例；随后完成 `M-J2`（多模型协作规程）9 项验收测试并再次通过 **20/20** 统一验收。数据库测试使用 PGlite，报告中没有跳过的必过步骤。[此前验收](.eng/evidence/TR-000044.log) · [后台专项](.eng/evidence/TR-000047.log) · [20/20 验收](.eng/evidence/TR-000051.log) · [M-J2 专项](.eng/evidence/TR-000053.log) · [最新统一验收](.eng/evidence/TR-000054.log)

第五轮真实 PostgreSQL 全量测试记录中，215 项通过、15 项跳过，2 个套件在临时库清理或并行初始化时失败（本机历史日志 `.eng/runtime/review/frz03-r5-real.log`）。第六轮改动待真实 PostgreSQL 全量复验。

### 2.3 模块（60 个）

需求追踪矩阵（`docs/TRACEABILITY.md`）中，本轮 596 个功能点已全部建立真实代码、测试与证据映射：其中无前端与外部未开通凭据依赖的纯后端/数据/治理确定性功能点已正式标为 `verified` **108 个**（覆盖率 **18.1%**），其余需与 `FRZ-04` 真库迁移、`FRZ-09` 前端界面或外部凭据联调的功能点诚实标为 `implemented` **488 个**。全平台非前端工程已分二十五批（`PKG-01` 至 `PKG-25`）全部实现并通过 **753 项**新增独立 TDD 验收测试（证据 [TR-000058](.eng/evidence/TR-000058.log) 至 [TR-000086](.eng/evidence/TR-000086.log)，映射总表见 [纯后端交接蓝图](docs/engineering/BACKEND-DOMAIN-HANDOFF.md)）；各 `M-*` 模块里程碑的最终勾选待 `FRZ-04` 真库合拢与 `FRZ-09` 前端界面挂载后统一验收。

### 2.4 七条主链路与零端口多主机全栈联调

- **纯后端领域与沙盒适配器端到端联调（`local` 档 `builtin`/`sandbox`）**：已在 [`packages/orchestration`](packages/orchestration/tests/orchestration.test.ts) 跑通全部七条核心主链路（`CH-1` 至 `CH-7`，27/27 通过，[TR-000074](.eng/evidence/TR-000074.log)），并在 [`packages/local-server`](packages/local-server/tests/local-server.test.ts) 通过零端口多主机 Web Fetch 跑通 `admin` / `ops` / `www` / `webhooks` / 买家站点跨主机 HTTP 端到端闭环（14/14 通过，[TR-000085](.eng/evidence/TR-000085.log)）。
- **内置浏览器对着本机全套服务栈与真实数据库的端到端走查**：未开始（待 `FRZ-04` 与 `FRZ-09` 应用页面完成后执行）。

### 2.5 上线前的九项检查（方案 §8.4）

已提供一键核验脚本 `pnpm launch:check`（[`tools/accept/launch-check.mjs`](tools/accept/launch-check.mjs)，底层由 [`@platform/launch-readiness`](packages/launch-readiness/src/index.ts) 驱动，证据 [TR-000082](.eng/evidence/TR-000082.log)），每次运行实时探测全部九项门槛并输出 `.eng/runtime/accept/launch-readiness.md`：

| 检查项 | 结果 |
|---|---|
| 模块验收 | 本机 `LOCAL_VERIFIED`（21 批后端/边缘/渲染/真库仓储/治理模块与哈希链自检全绿）；带前端界面与 `0950` 全表的整体验收待 `FRZ-04`/`FRZ-09` |
| 主链路 | 本机 `LOCAL_VERIFIED`（`CH-1..CH-7` 七条主链路纯后端端到端 7/7 实测通过，[TR-000074](.eng/evidence/TR-000074.log)、[TR-000082](.eng/evidence/TR-000082.log)）；浏览器全栈走查待 `FRZ-09` |
| 租户隔离 | `PARTIAL_EXTERNAL_BLOCKED`：本机 PostgreSQL PGlite/Bridge `FORCE RLS` 基线表与真实仓储（[TR-000081](.eng/evidence/TR-000081.log)）及领域/API 跨租户拦截全部通过；九个自托管开源系统真实容器隔离受 `B-004` 阻塞 |
| 钱包 | 本机 `LOCAL_VERIFIED`（`BuiltinWalletLedger` 50 并发零透支、10 次重放幂等、五币种汇率与每日对账 0 误差，[TR-000065](.eng/evidence/TR-000065.log)、[TR-000082](.eng/evidence/TR-000082.log)） |
| 模型质量 | `PARTIAL_EXTERNAL_BLOCKED`：96 例注入攻击语料 100% 隔离与 20 家合成种子商户（灯饰 10 + 小家电 10）静态编译/C6/CWV 基准 20/20 通过（[TR-000082](.eng/evidence/TR-000082.log)）；真实模型端点与 20 家授权商户资料受 `B-005`、`B-009` 阻塞 |
| 守卫 | 本机 `LOCAL_VERIFIED`（`H5` 防注入护栏、`C6` 发布质检、双向 PII 脱敏与 `H1` 五硬规则路由全绿，[TR-000059](.eng/evidence/TR-000059.log)、[TR-000082](.eng/evidence/TR-000082.log)） |
| 社媒 | `PARTIAL_EXTERNAL_BLOCKED`：`F3` 七道程序闸门、沙盒发帖与回调验签幂等已通过（[TR-000059](.eng/evidence/TR-000059.log)、[TR-000079](.eng/evidence/TR-000079.log)）；真实聚合商沙箱受 `B-007` 阻塞 |
| 收款 | `PARTIAL_EXTERNAL_BLOCKED`：零卡号 PAN 拦截、改户 24h 冷静期、10 次重放幂等、主动补单与零抽佣退款已通过（[TR-000072](.eng/evidence/TR-000072.log)、[TR-000082](.eng/evidence/TR-000082.log)）；真实支付沙箱受 `B-007` 阻塞 |
| 回滚 | 本机 `LOCAL_VERIFIED`（C7 静态站点版本指针回滚与 H2 工作流逆序 Saga 补偿实测通过，[TR-000082](.eng/evidence/TR-000082.log)） |

## 3. 本机验不了的

这些不是“还没做”，而是在这台机器、现有授权下做不到，都登记在 `BLOCKERS.md`：

- 九个自托管开源系统的真实集成与跨租户测试（要容器运行时和更大的机器，或云主机）。
- 模型接口、社媒发帖、支付收款、发信、短信、域名与证书等真实集成需要外部账号。FRZ-06 计划提供本地沙盒适配器，沙盒验证与真实集成将分别留证。
- 要真实流量才能量的指标：可用性、通知时效、完成率、计量与供应商账单的差异。
- 模型质量：要 20 家种子商户的资料和书面同意。
- 渗透测试与外部评审。

## 4. 怎么复核

```bash
pnpm accept                        # 一条命令跑完全部必过项，报告在 .eng/runtime/accept/latest.md
pnpm launch:check                  # 一键实测方案 §8.4 上线前九项检查与 20 家合成商户基准，报告在 .eng/runtime/accept/launch-readiness.md
node tools/eng/cli.mjs recover --dry-run # 检查恢复报告
node tools/eng/cli.mjs audit       # 标了“通过”的任务是否都有有效证据
node tools/accept/check-links.mjs # 工程文档相对链接
pnpm test:eng                      # 恢复能力的自动化测试
pnpm --filter @platform/db run test
pnpm --filter @platform/core run test
pnpm --filter @platform/sitespec run test
pnpm test:gates && pnpm lint && pnpm gate:license && pnpm gate:secrets
```
