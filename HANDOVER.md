# 会话交接

自动区由 `node tools/eng/cli.mjs render` 维护；人工补充的交接说明写在自动区之外。

<!-- eng:auto:start -->
## 当前交接状态（自动生成）

- 阶段：foundation；需求基线：V4.4（claude/方案/外贸AI建站平台-开发方案-V4.4.md）；架构版本：A1
- 最近检查点：CP-000008（2026-11-25T18:58:07.824Z）恢复前保全未提交改动
- 数据库迁移版本：0004_roles.sql

### 进行中的任务

| ID | 标题 | 状态 | Agent | 分支 | worktree |
|---|---|---|---|---|---|
| ENG-01 | 工程状态系统 CLI（tools/eng）：事件日志、任务与锁、证据、检查点、恢复、备份 | 进行中 | lead-f2fa22a5 |  |  |
| ENG-05 | 开发服务栈与本机 PostgreSQL 18（Preview 通道） | 进行中 | lead-f2fa22a5 |  |  |
| FRZ-03 | 数据访问层与迁移器 packages/db（PG 与 PGlite 双驱动、带租户上下文的事务） | 待审查 | lead-f2fa22a5 |  |  |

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

### 推荐的下一批任务

| ID | 优先级 | 标题 | 验收条件 |
|---|---|---|---|
| FRZ-05 | P0 | 共享结构定稿：站点配置、事实引用、领域事件、内部接口的类型 | packages/sitespec 与 packages/core 的类型与 JSON Schema 有测试；示例数据通过校验，非法数据被拒 |
| FRZ-08 | P0 | 质量门禁：类型检查、规范检查、测试、许可闸门、密钥与依赖扫描（J3、J5-02） | 门禁脚本能拦下一个禁用许可的依赖和一个提交进来的密钥 |
| M-J1 | P0 | 模块 J1 仓库与工程规范（R1，0 个功能点） | docs/spec/modules/ 里 J1 的“验收”一栏有自动化测试且全绿；功能点逐条有测试；有跨租户测试；关键动作写审计日志；后台文案中英文齐全 |
| M-J2 | P0 | 模块 J2 多模型协作规程（R1，9 个功能点） | docs/spec/modules/ 里 J2 的“验收”一栏有自动化测试且全绿；功能点逐条有测试；有跨租户测试；关键动作写审计日志；后台文案中英文齐全 |
| ENG-09 | P1 | 持久化工程文档：PRD、ARCHITECTURE、API、DATABASE、SECURITY、TESTING、DEPLOYMENT、ACCEPTANCE | 各文档与实际代码一致；链接可达 |

### 恢复指令

新会话先运行 `node tools/eng/cli.mjs recover`（或使用 `project-recovery` 技能），按它给出的“下一步”继续。
<!-- eng:auto:end -->
