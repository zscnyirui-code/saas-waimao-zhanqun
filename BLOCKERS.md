# 阻塞事项

自动区由 `node tools/eng/cli.mjs render` 维护；需要所有者处理的事项集中写在这里。

<!-- eng:auto:start -->
## 阻塞项登记（自动生成）

### 未解决 · 18

| 编号 | 类型 | 事项 | 说明 | 需要谁做什么 | 影响的任务 | 登记时间 |
|---|---|---|---|---|---|---|
| B-002 | owner_approval | 沙盒不允许监听和连接本机端口 | 数据库与各应用只能经 Preview 通道运行；连真实数据库的测试和所有 Git 写操作要逐条申请脱离沙盒。详见 docs/ENVIRONMENT.md 第 4 节。 | 可选：所有者在 Claude Code 设置里加 sandbox.network.allowLocalBinding: true（立即生效）。属于安全设置，我不改。不加也能继续，只是审批次数多。 |  | 2026-11-25T18:37:39.216Z |
| B-003 | owner_approval | 没有独立于项目磁盘的备份位置 | /Volumes 下没有外接卷；沙盒只允许写项目目录，所以备份目前只能落在项目内的 .backups/，与项目在同一块盘上，防不了磁盘损坏。当前阶段不使用云端 Git 与云存储。 | 所有者指定一个独立的备份位置（外接硬盘或另一块盘上的目录），并允许写入；之后用 project set --backup-dest 配置。 | ENG-06 | 2026-11-25T18:37:39.278Z |
| B-005 | external_credential | 产品推理用的模型接口密钥都还没有 | DeepSeek、阿里云百炼国际站、Anthropic、OpenAI（决策 33：云与模型账号都还没有；决策 68：开在美国公司名下）。产品推理必须与开发用的 Claude 订阅分离，所以本机只能用确定性的沙盒模型做联调，模型质量无法核对。 | 所有者开通账号并提供密钥（填进 .env，不入库）。 | M-H1、M-H3、M-C2、M-B1 | 2026-11-25T18:37:39.402Z |
| B-006 | external_credential | Cloudflare、云主机、域名都还没有 | 买家站点的边缘分发、自定义域名与证书、人机验证、生产部署都依赖它们。本机用同接口的本地实现代替。 | 所有者开通 Cloudflare 与云主机账号，注册品牌域与中性的站点域（方案 §4.1）。 | M-C7、M-C8、M-D1 | 2026-11-25T18:37:39.461Z |
| B-007 | external_credential | 社媒聚合商、支付沙箱、视频模型接口都还没有 | bundle.social；PayPal 与 Airwallex 的沙箱；视频模型接口。R2 的社媒、收款、媒体制作只能先在沙盒适配器上开发和测试。 | 所有者开通账号并提供沙箱凭据。 | M-F1、M-F3、M-F4、M-E2 | 2026-11-25T18:37:39.523Z |
| B-008 | external_credential | 发信、短信与消息渠道都还没有 | Amazon SES（发信域名要预热）、短信通道、微信登录与通知（第三方代办，决策 71）、WhatsApp Business（Meta 商业验证，数周）、Telegram、Apple 登录。本机用邮件收件箱沙盒代替，验证码与通知都能在本机看到。 | 所有者办理各项申请；批下来一项开一项。 | M-A6、M-A1、M-D3、M-D5 | 2026-11-25T18:37:39.585Z |
| B-009 | external_review | 种子商户资料与评估集还没有 | 20 家种子商户的资料和书面同意（决策 18）。没有它，事实抽取准确率 95%、英文文案事实一致性 100% 这两个门槛无法核对；研发工具也不能接触未经同意的真实商户资料（J2-08）。 | 所有者提供经商户书面同意的资料；在此之前我用自己编写的合成资料做评估集。 | M-H3、M-B1 | 2026-11-25T18:37:39.650Z |
| B-010 | external_review | 法律模板、兼职评审与渗透测试 | 隐私政策与条款模板要当地律师审核后才能启用（决策 100：线下处理）；钱包、隔离、守卫要兼职评审逐行看；公开发布前要做渗透测试（决策 56）。 | 所有者安排。系统侧我先放占位模板并标明未经法律审核。 | M-C10、M-I5 | 2026-11-25T18:37:39.714Z |
| B-011 | owner_approval | 企业验证与制裁筛查的服务商未选型 | 方案 §4.7 写明在冻结接口阶段选型；这类服务要付费账号。 | 所有者选定服务商并提供凭据；在此之前用沙盒适配器加人工审核队列。 | M-A4 | 2026-11-25T18:37:39.777Z |
| B-012 | owner_approval | 几条规格裁定会影响商业结果，请所有者确认（不阻塞开发） | 已按下列裁定实现并继续开发，所有者改判后再调整：R-001 事实到期当天起停止对外展示（宁早不晚）；R-002 中会影响结果的几条流转：企业验证 通过→审核中（复核期间信任等级）、询盘 成交→洽谈中与流失→处理中（漏斗统计）、收款 争议中→成功或已退款；R-009 退款只归所有者与财务，不能单独授权；R-032 系统只能把“新”询盘判成垃圾，之后只有人能标；另有可选项：粤语标签（yue、yue-HK）目前落到兜底语言，是否归到繁体。详见 docs/spec/rulings.md。 | 所有者逐条回复“同意”或给出改判；不回复则按现裁定执行 | FRZ-05、M-B2、M-A4、M-D2、M-E3、M-A2 | 2026-11-25T23:43:35.034Z |
| B-013 | owner_approval | 可选：在项目设置里禁止用 npx 调用 modern-web-guidance | 现在靠项目技能与 CLAUDE.md 要求只经 tools/dev/mwg.mjs 调用（锁定版本、关遥测）。若要在工具层面兜底，可在项目的 Claude Code 设置里给 npx *modern-web-guidance* 与 pnpx *modern-web-guidance* 加 deny 规则。这是改权限配置，我不自行修改。 | 所有者决定是否添加这两条 deny 规则（不加也不影响开发） |  | 2026-11-25T23:43:35.135Z |
| B-014 | external_review | 交叉评审没有第二个模型认领：4 个 XR 任务就绪未开始，PKG-01..37 没有登记 XR | XR-ENG-12、XR-ENG-13、XR-ENG-15、XR-FRZ-08 均为 ready、无人认领。ENG-12、FRZ-08 在交叉评审进流程（19f2005）之前已标 completed，按现行 §4 应停在 passed；PKG-01..37 共 37 个批次任务都没有 XR。Claude 会话调不到 Codex 或 Gemini。核对记录：任务进度/已完成/2026-11-29-进度记录与代码一致性修正.html | 所有者按 docs/engineering/agents/owner-setup.md 开启 ENG-15 流水线（Codex/Gemini Action 在 PR 上评审），或让 Codex、Gemini 会话手动认领这 4 个 XR；再决定 PKG-01..37 是否补登 XR | XR-ENG-12、XR-ENG-13、XR-ENG-15、XR-FRZ-08 | 2026-11-29T19:50:07.477Z |
| B-015 | owner_approval | FRZ-07 自托管九系统验证需在所有者云主机重跑（XR-FRZ-07 六条中级） | 评审 docs/engineering/reviews/FRZ-07-cross-review.md：验收器不保存也不校验原始运行输出、hyperswitch 复跑会失败、实测未用加固参数、部分删除走直接 SQL、子资源残留未断言、出网白名单（J5-06）只是环境变量。云端会话没有 Docker，改动无法验证。 | 在云主机按修复后的脚本重跑并提交原始输出 | FIX-FRZ-07、FRZ-07 | 2026-12-03T06:56:38.136Z |
| B-016 | owner_approval | docs/ENVIRONMENT.md 记有云主机公网 IP 与 root 密码登录方式 | 2026-11-29 引入的既有内容（约第 120 行），FRZ-07 评审时发现。仓库私有，但地址与登录方式不应留在版本库，移除也不会清掉历史。 | 所有者决定是否移除、是否关闭 root 密码登录与公网 22 端口 |  | 2026-12-03T06:56:38.254Z |
| B-017 | owner_approval | 未设置 APP_PROFILE 时的默认档位：继续按 local，还是部署入口失败关闭 | XR-FIX-FRZ-06 实测：NODE_ENV=production 且未设 APP_PROFILE 时适配器按 local 处理并用公开签名种子，伪造的收款回调与签名 URL 被接受；后台登录页同样开放并显示 devCode（XR-FRZ-09 L4）。@platform/db 对未设置按线上处理，两处相反。FRZ-09 锁定测试要求未设置时本机登录可用。 | 所有者裁定；不回复则按评审建议执行：Workers、local-server 集群与后台生产构建在 NODE_ENV=production 且未设 APP_PROFILE 时拒绝启动，单测与开发服务仍默认 local | FIX-FRZ-06-B、FRZ-06 | 2026-12-03T09:15:00.023Z |
| B-018 | owner_approval | PR 门禁可被绕过（XR-ENG-19 高 2）：修复前“检查全绿即自合并”不安全，测试服务器会执行任何合并进 main 的代码 | 交叉合并历史可让策略看不到对受保护文件的回滚；.npmrc/pnpm-workspace.yaml 不受保护，可让 agents-ci 假绿并在自动部署时以可免密 sudo 的部署用户执行代码。详见 docs/engineering/reviews/ENG-19-cross-review.md。 | 所有者在 FIX-ENG-19 合并前对自合并保持人工把关（或开 agents:stop）；FIX-ENG-19 的 PR 改 tools/ 与 .github/，需所有者贴 agents:manual | FIX-ENG-19、ENG-19 | 2026-12-03T09:15:33.638Z |
| B-019 | owner_approval | 商户后台接真实 AI 模型需要所有者配置凭据与运营数据（FU-C3-PUCK-D-GW 后续 2B/2C/2D） | 后台模型网关已按租户从数据库装配（见 docs/engineering/FU-C3-PUCK-D-GW-SPEC.md），但仓库没有 LiteLLM 凭据、虚拟密钥加密方案，也没有端点、价目、预设、上限默认行、site.patch 提示词等运营种子，所以 getModelGateway 仍返回 null，编辑器 AI 用沙盒规则。 | 所有者在云主机配置 LITELLM_BASE_URL、FIELD_ENCRYPTION_KEY、ADAPTER_MODE=live 与 LiteLLM 侧供应商密钥；批准虚拟密钥加密格式 ADR；提供或批准运营种子数据 | FU-C3-PUCK-D-GW-2C | 2026-12-04T08:06:44.326Z |
| B-020 | owner_approval | 加新迁移需要改 migration-auditor 锁定的迁移计数（72/65） | FU-C3-PUCK-D-GW 的数据库补法（平台闸状态商户可读、model_spend_cap 默认行、model_call PENDING 与幂等键非空、端点结构化输出列）都要新迁移，而 packages/migration-auditor/tests/migration-auditor.test.ts 写死迁移数量并已锁定。 | 所有者裁定是否允许测试作者把迁移计数断言改为随迁移目录变化（或批准逐次更新），之后才能做 2E | FU-C3-PUCK-D-GW-2E | 2026-12-04T08:06:44.465Z |

### 已解决 · 2

| 编号 | 类型 | 事项 | 解决方式 | 解决时间 |
|---|---|---|---|---|
| B-001 | environment | 全局设置把子代理模型映射成了不存在的 deepseek-flash | 2026-11-28 核实已解除：~/.claude/settings.json、项目 .claude/settings.json 与进程环境里都已没有 ANTHROPIC_MODEL、ANTHROPIC_DEFAULT_OPUS/SONNET/HAIKU_MODEL、CLAUDE_CODE_SUBAGENT_MODEL；用 Agent 工具的 opus 档位起的独立测试子代理实测可用（写出 tools/accept/tests/frz08-test-script-honored.test.mjs）。CLAUDE.md 第 5 节已改为按任务分档。 | 2026-11-28T15:41:51.714Z |
| B-004 | owner_approval | 九个自托管开源系统在本机无法拉起验证 | 2026-12-02 已在所有者提供的 31 GiB Linux 云主机安装官方 Docker 29.10.1 + Compose v5.8.1（仅绑本地回环，不开放公网端口），拉起 selfhosted-stack.json 中全部 9 个官方 @sha256 自托管开源容器（logto、litellm、lago、novu、chatwoot、trigger_dev、umami、langfuse、hyperswitch）并通过真实 HTTP API 完成每个系统建租户、做业务动作、按租户删除与对照租户隔离实测（证据 TR-000151，报告 infra/selfhosted/verification-report.json）；本机 16 GB 开发档位继续使用 builtin 退路实现。 | 2026-12-02T16:58:01.085Z |
<!-- eng:auto:end -->
