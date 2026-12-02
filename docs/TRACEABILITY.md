# 需求追踪矩阵

> 本文件由 `node tools/eng/cli.mjs render` 生成，不要手工编辑；要改用 `eng req set …`。

需求基线：V4.4（claude/方案/外贸AI建站平台-开发方案-V4.4.md）。功能点共 647 个，本轮 596 个；已验证 9，已验收 0，本轮覆盖率 1.5%。

状态含义：计划中 → 开发中 → 已实现（代码写完，还没有通过的测试证据）→ 已验证（有通过的测试证据和真实存在的测试文件）→ 已验收（所有者或阶段验收确认）。

| 状态 | 数量 |
|---|---|
| 计划中 | 50 |
| 开发中 | 415 |
| 已实现 | 122 |
| 已验证 | 9 |
| 以后再做 | 51 |

## 按模块汇总

| 模块 | 名称 | 线 | 功能点 | 已验证 | 已验收 |
|---|---|---|---|---|---|
| A1 | 注册与登录 | 1 | 15 | 0 | 0 |
| A2 | 组织、成员与权限 | 1 | 9 | 0 | 0 |
| A3 | 自助开通向导 | 12 | 18 | 0 | 0 |
| A4 | 企业验证与信任分级 | 12 | 13 | 0 | 0 |
| A5 | 钱包与按量计费 | 2 | 25 | 0 | 0 |
| A6 | 通知中心 | 11 | 14 | 0 | 0 |
| A7 | 帮助与支持 | 12 | 7 | 0 | 0 |
| B1 | 资料进件与解析 | 5 | 15 | 0 | 0 |
| B2 | 事实账本 | 6 | 14 | 0 | 0 |
| B3 | 企业与品牌档案 | 6 | 9 | 0 | 0 |
| B4 | 产品信息管理 | 6 | 13 | 0 | 0 |
| B5 | 素材库 | 7 | 9 | 0 | 0 |
| B6 | 行业包：灯饰与小家电全品类 | 7 | 15 | 0 | 0 |
| B7 | 术语库与翻译记忆 | 6 | 5 | 0 | 0 |
| C1 | 站点配置与组件库 | 8 | 9 | 0 | 0 |
| C2 | AI 建站 | 8 | 12 | 0 | 0 |
| C3 | 可视化编辑器 | 9 | 15 | 0 | 0 |
| C4 | AI 对话改站 | 8 | 10 | 0 | 0 |
| C5 | 多语言与本地化 | 10 | 9 | 0 | 0 |
| C6 | 发布、版本与自动质检 | 10 | 12 | 0 | 0 |
| C7 | 买家站点渲染与托管 | 10 | 12 | 0 | 0 |
| C8 | 域名与证书 | 10 | 13 | 0 | 0 |
| C9 | 搜索与 AI 搜索可见性 | 10 | 9 | 0 | 0 |
| C10 | 合规组件与法律页面 | 10 | 8 | 0 | 0 |
| D1 | 询盘入口 | 11 | 12 | 0 | 0 |
| D2 | 询盘收件箱 | 11 | 12 | 0 | 0 |
| D3 | 回复助手与邮件通道 | 11 | 12 | 0 | 0 |
| D4 | 客户与线索 | 19 | 8 | 0 | 0 |
| D5 | 站点 AI 客服 | 17 | 9 | 0 | 0 |
| D6 | 展会与线下 |  | 4 | 0 | 0 |
| E1 | 报价单与形式发票 | 18 | 11 | 0 | 0 |
| E2 | 支付机构连接 | 18 | 16 | 0 | 0 |
| E3 | 收款单与里程碑 | 18 | 11 | 0 | 0 |
| E4 | 对账、退款与争议 | 18 | 6 | 0 | 0 |
| E5 | 平台佣金 |  | 5 | 0 | 0 |
| F1 | 社媒账号连接 | 15 | 9 | 0 | 0 |
| F2 | 内容计划 | 15 | 9 | 0 | 0 |
| F3 | 自动发布与闸门 | 15 | 16 | 0 | 0 |
| F4 | 媒体制作 | 16 | 10 | 0 | 0 |
| F5 | 互动管理 |  | 5 | 0 | 0 |
| F6 | 内容中心 |  | 6 | 0 | 0 |
| F7 | 合规的主动开发 |  | 4 | 0 | 0 |
| F8 | 营销活动与落地页 |  | 3 | 0 | 0 |
| G1 | 站点统计 | 13 | 8 | 0 | 0 |
| G2 | 询盘漏斗与归因 | 19 | 5 | 0 | 0 |
| G3 | 社媒效果回流 | 19 | 5 | 0 | 0 |
| G4 | 经营周报 | 19 | 5 | 0 | 0 |
| G5 | 搜索表现 |  | 3 | 0 | 0 |
| G6 | 数据导出与接口 |  | 3 | 0 | 0 |
| H1 | 模型网关与模型选择 | 3 | 26 | 0 | 0 |
| H2 | 工作流 | 4 | 10 | 0 | 0 |
| H3 | 提示词与评估 | 8 | 8 | 0 | 0 |
| H4 | 检索与知识 | 8 | 6 | 0 | 0 |
| H5 | 安全护栏 | 3 | 7 | 0 | 0 |
| H6 | 自主度与常设授权 | 4 | 5 | 0 | 0 |
| H7 | 经营助手（对话入口） | 19 | 8 | 0 | 0 |
| I1 | 平台运营台 | 13 | 9 | 0 | 0 |
| I2 | 信任与安全 | 13 | 8 | 0 | 0 |
| I3 | 审计日志 | 4 | 6 | 0 | 0 |
| I4 | 计量与成本 | 2 | 8 | 0 | 0 |
| I5 | 合规运营 | 13 | 15 | 0 | 0 |
| I6 | 可观测性、备份与安全工程 | 13 | 11 | 0 | 0 |
| I7 | 平台官网与获客 | 13 | 5 | 0 | 0 |
| I8 | 代理商与开放连接 |  | 4 | 0 | 0 |
| J2 | 多模型协作规程 | 0 | 9 | 9 | 0 |
| J5 | 开源组件的选用与治理 | 0 | 15 | 0 | 0 |

## A1 注册与登录

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| A1-01 | 注册方式 | R1 | 开发中 | PKG-04 | packages/tenancy/src/auth-and-org.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064 |
| A1-02 | 注册即建租户 | R1 | 开发中 | PKG-04 | packages/tenancy/src/auth-and-org.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064 |
| A1-03 | 防滥用 | R1 | 开发中 | PKG-04 | packages/tenancy/src/auth-and-org.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064 |
| A1-04 | 地区信号 | R1 | 开发中 | PKG-04 | packages/tenancy/src/auth-and-org.ts<br>packages/tenancy/src/security-and-billing-pro.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064、TR-000097 |
| A1-05 | 会话 | R1 | 开发中 | PKG-04 | packages/tenancy/src/auth-and-org.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064 |
| A1-06 | 两步验证 | R1 | 开发中 | PKG-04 | packages/tenancy/src/auth-and-org.ts<br>packages/tenancy/src/security-and-billing-pro.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064、TR-000097 |
| A1-07 | 敏感操作再验证 | R1 | 开发中 | PKG-04 | packages/tenancy/src/auth-and-org.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064 |
| A1-08 | 账号恢复 | R1 | 开发中 | PKG-04 | packages/tenancy/src/auth-and-org.ts<br>packages/tenancy/src/security-and-billing-pro.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064、TR-000097 |
| A1-09 | 法律文件接受 | R1 | 开发中 | PKG-04 | packages/tenancy/src/auth-and-org.ts<br>packages/db-repositories/src/extended-sql-repos.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064、TR-000098 |
| A1-10 | 内测邀请码 | R1 | 开发中 | PKG-04 | packages/tenancy/src/auth-and-org.ts<br>packages/tenancy/src/security-and-billing-pro.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064、TR-000097 |
| A1-11 | 登录保护 | R1 | 开发中 | PKG-04 | packages/tenancy/src/auth-and-org.ts<br>packages/tenancy/src/security-and-billing-pro.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064、TR-000097 |
| A1-12 | 在中国大陆的可达性 | R1 | 计划中 | PKG-04 | packages/tenancy/src/auth-and-org.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064 |
| A1-13 | 身份服务 | R1 | 开发中 | PKG-04 | packages/tenancy/src/auth-and-org.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064 |
| A1-14 | 微信登录 | R2 | 计划中 | PKG-04 | packages/tenancy/src/auth-and-org.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064 |
| A1-15 | 手机号登录 | R1 | 开发中 | PKG-04 | packages/tenancy/src/auth-and-org.ts<br>packages/tenancy/src/security-and-billing-pro.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064、TR-000097 |

## A2 组织、成员与权限

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| A2-01 | 角色 | R1 | 开发中 | PKG-04 | packages/tenancy/src/auth-and-org.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064 |
| A2-02 | 权限矩阵 | R1 | 已实现 | PKG-04 | packages/tenancy/src/auth-and-org.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064 |
| A2-03 | 邀请成员 | R1 | 开发中 | PKG-04 | packages/tenancy/src/auth-and-org.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064 |
| A2-04 | 移除与转让 | R1 | 开发中 | PKG-04 | packages/tenancy/src/auth-and-org.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064 |
| A2-05 | 一人多租户 | R1 | 开发中 | PKG-04 | packages/tenancy/src/auth-and-org.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064 |
| A2-06 | 询盘可见范围 | R1 | 开发中 | PKG-04 | packages/tenancy/src/auth-and-org.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064 |
| A2-07 | 审批人 | R2 | 开发中 | PKG-04 | packages/tenancy/src/auth-and-org.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064 |
| A2-08 | 支持人员代入 | R1 | 开发中 | PKG-04 | packages/tenancy/src/auth-and-org.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064 |
| A2-09 | 成员操作记录 | R1 | 开发中 | PKG-04 | packages/tenancy/src/auth-and-org.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064 |

## A3 自助开通向导

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| A3-01 | 步骤 | R1 | 开发中 | PKG-13 | packages/orchestration/src/onboarding.ts<br>packages/db-repositories/src/extended-sql-repos.ts | packages/orchestration/tests/orchestration.test.ts | TR-000074、TR-000098 |
| A3-02 | 断点续做 | R1 | 开发中 | PKG-13 | packages/orchestration/src/onboarding.ts | packages/orchestration/tests/orchestration.test.ts | TR-000074 |
| A3-03 | 最低资料要求 | R1 | 开发中 | PKG-13 | packages/orchestration/src/onboarding.ts | packages/orchestration/tests/orchestration.test.ts | TR-000074 |
| A3-04 | 手机拍照进件 | R1 | 计划中 | PKG-13 | packages/orchestration/src/onboarding.ts | packages/orchestration/tests/orchestration.test.ts | TR-000074 |
| A3-05 | 旧网站导入 | R1 | 开发中 | PKG-13 | packages/orchestration/src/onboarding.ts | packages/orchestration/tests/orchestration.test.ts | TR-000074 |
| A3-06 | 示例预览 | R1 | 开发中 | PKG-13 | packages/orchestration/src/onboarding.ts | packages/orchestration/tests/orchestration.test.ts | TR-000074 |
| A3-07 | 等待体验 | R1 | 计划中 | PKG-13 | packages/orchestration/src/onboarding.ts | packages/orchestration/tests/orchestration.test.ts | TR-000074 |
| A3-08 | 事实确认 | R1 | 计划中 | PKG-13 | packages/orchestration/src/onboarding.ts | packages/orchestration/tests/orchestration.test.ts | TR-000074 |
| A3-09 | 风格选择 | R1 | 开发中 | PKG-13 | packages/orchestration/src/onboarding.ts | packages/orchestration/tests/orchestration.test.ts | TR-000074 |
| A3-10 | 上线检查 | R1 | 开发中 | PKG-13 | packages/orchestration/src/onboarding.ts | packages/orchestration/tests/orchestration.test.ts | TR-000074 |
| A3-11 | 任务中心 | R1 | 开发中 | PKG-13 | packages/orchestration/src/onboarding.ts<br>packages/db-repositories/src/extended-sql-repos.ts | packages/orchestration/tests/orchestration.test.ts | TR-000074、TR-000098 |
| A3-12 | 流失挽回 | R1 | 开发中 | PKG-13 | packages/orchestration/src/onboarding.ts | packages/orchestration/tests/orchestration.test.ts | TR-000074 |
| A3-13 | 向导内求助 | R2 | 开发中 | PKG-13 | packages/orchestration/src/onboarding.ts | packages/orchestration/tests/orchestration.test.ts | TR-000074 |
| A3-14 | 漏斗指标 | R1 | 开发中 | PKG-13 | packages/orchestration/src/onboarding.ts | packages/orchestration/tests/orchestration.test.ts | TR-000074 |
| A3-15 | 费用提示 | R1 | 开发中 | PKG-13 | packages/orchestration/src/onboarding.ts | packages/orchestration/tests/orchestration.test.ts | TR-000074 |
| A3-16 | 导入已有内容 | R1 | 开发中 | PKG-13 | packages/orchestration/src/onboarding.ts | packages/orchestration/tests/orchestration.test.ts | TR-000074 |
| A3-17 | 读取别家平台页面的规则 | R1 | 开发中 | PKG-13 | packages/orchestration/src/onboarding.ts | packages/orchestration/tests/orchestration.test.ts | TR-000074 |
| A3-18 | 社媒内容导入 | R1 | 计划中 | PKG-13 | packages/orchestration/src/onboarding.ts | packages/orchestration/tests/orchestration.test.ts | TR-000074 |

## A4 企业验证与信任分级

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| A4-01 | 信任等级 | R1 | 已实现 | PKG-04 | packages/tenancy/src/kyb-and-trust.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064 |
| A4-02 | T0 的能力 | R1 | 开发中 | PKG-04 | packages/tenancy/src/kyb-and-trust.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064 |
| A4-03 | T1 的能力 | R1 | 开发中 | PKG-04 | packages/tenancy/src/kyb-and-trust.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064 |
| A4-04 | T2 的能力 | R2 | 开发中 | PKG-04 | packages/tenancy/src/kyb-and-trust.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064 |
| A4-05 | 资料收集 | R1 | 开发中 | PKG-04 | packages/tenancy/src/kyb-and-trust.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064 |
| A4-06 | 自动核验 | R2 | 开发中 | PKG-04 | packages/tenancy/src/kyb-and-trust.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064 |
| A4-07 | 制裁与受限地区筛查 | R1 | 开发中 | PKG-04 | packages/tenancy/src/kyb-and-trust.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064 |
| A4-08 | 风险评分与例外队列 | R1 | 开发中 | PKG-04 | packages/tenancy/src/kyb-and-trust.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064 |
| A4-09 | 模型使用资格 | R1 | 已实现 | PKG-04 | packages/tenancy/src/kyb-and-trust.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064 |
| A4-10 | 复核 | R2 | 开发中 | PKG-04 | packages/tenancy/src/kyb-and-trust.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064 |
| A4-11 | 文件保管 | R1 | 开发中 | PKG-04 | packages/tenancy/src/kyb-and-trust.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064 |
| A4-12 | 结果与申诉 | R1 | 开发中 | PKG-04 | packages/tenancy/src/kyb-and-trust.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064 |
| A4-13 | 验证的时机与费用 | R1 | 开发中 | PKG-04 | packages/tenancy/src/kyb-and-trust.ts | packages/tenancy/tests/tenancy.test.ts | TR-000064 |

## A5 钱包与按量计费

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| A5-01 | 计费原则 | R1 | 开发中 | PKG-05 | packages/adapters/src/wallet-ledger.ts | packages/adapters/tests/wallet-ledger.test.ts | TR-000065 |
| A5-02 | 计量单位 | R1 | 开发中 | PKG-05 | packages/adapters/src/wallet-ledger.ts | packages/adapters/tests/wallet-ledger.test.ts | TR-000065 |
| A5-03 | 计价方式 | R1 | 已实现 | PKG-05 | packages/adapters/src/wallet-ledger.ts | packages/adapters/tests/wallet-ledger.test.ts | TR-000065 |
| A5-04 | 价目表 | R1 | 开发中 | PKG-05 | packages/adapters/src/wallet-ledger.ts<br>packages/tenancy/src/security-and-billing-pro.ts | packages/adapters/tests/wallet-ledger.test.ts | TR-000065、TR-000097 |
| A5-05 | 钱包 | R1 | 开发中 | PKG-05 | packages/adapters/src/wallet-ledger.ts | packages/adapters/tests/wallet-ledger.test.ts | TR-000065 |
| A5-06 | 充值 | R1 | 开发中 | PKG-05 | packages/adapters/src/wallet-ledger.ts | packages/adapters/tests/wallet-ledger.test.ts | TR-000065 |
| A5-07 | 自动充值 | R2 | 开发中 | PKG-05 | packages/adapters/src/wallet-ledger.ts<br>packages/tenancy/src/security-and-billing-pro.ts | packages/adapters/tests/wallet-ledger.test.ts | TR-000065、TR-000097 |
| A5-08 | 不赠送额度 | R1 | 开发中 | PKG-05 | packages/adapters/src/wallet-ledger.ts | packages/adapters/tests/wallet-ledger.test.ts | TR-000065 |
| A5-09 | 事前预估 | R1 | 开发中 | PKG-05 | packages/adapters/src/wallet-ledger.ts | packages/adapters/tests/wallet-ledger.test.ts | TR-000065 |
| A5-10 | 冻结与结算 | R1 | 开发中 | PKG-05 | packages/adapters/src/wallet-ledger.ts | packages/adapters/tests/wallet-ledger.test.ts | TR-000065 |
| A5-11 | 事后明细 | R1 | 开发中 | PKG-05 | packages/adapters/src/wallet-ledger.ts | packages/adapters/tests/wallet-ledger.test.ts | TR-000065 |
| A5-12 | 失败与被拦下的内容 | R1 | 开发中 | PKG-05 | packages/adapters/src/wallet-ledger.ts | packages/adapters/tests/wallet-ledger.test.ts | TR-000065 |
| A5-13 | 预算 | R1 | 开发中 | PKG-05 | packages/adapters/src/wallet-ledger.ts | packages/adapters/tests/wallet-ledger.test.ts | TR-000065 |
| A5-14 | 余额不足 | R1 | 开发中 | PKG-05 | packages/adapters/src/wallet-ledger.ts | packages/adapters/tests/wallet-ledger.test.ts | TR-000065 |
| A5-15 | 免费资源的上限 | R1 | 开发中 | PKG-05 | packages/adapters/src/wallet-ledger.ts | packages/adapters/tests/wallet-ledger.test.ts | TR-000065 |
| A5-16 | 防滥用 | R1 | 开发中 | PKG-05 | packages/adapters/src/wallet-ledger.ts | packages/adapters/tests/wallet-ledger.test.ts | TR-000065 |
| A5-17 | 退款 | R1 | 开发中 | PKG-05 | packages/adapters/src/wallet-ledger.ts | packages/adapters/tests/wallet-ledger.test.ts | TR-000065 |
| A5-18 | 账单争议 | R1 | 开发中 | PKG-05 | packages/adapters/src/wallet-ledger.ts | packages/adapters/tests/wallet-ledger.test.ts | TR-000065 |
| A5-19 | 发票与收据 | R1 | 开发中 | PKG-05 | packages/adapters/src/wallet-ledger.ts<br>packages/tenancy/src/security-and-billing-pro.ts | packages/adapters/tests/wallet-ledger.test.ts | TR-000065、TR-000097 |
| A5-20 | 自带模型密钥 | R1 | 以后再做 |  |  |  |  |
| A5-21 | 汇率 | R1 | 已实现 | PKG-05 | packages/adapters/src/wallet-ledger.ts | packages/adapters/tests/wallet-ledger.test.ts | TR-000065 |
| A5-22 | 防止钱包被别人耗尽 | R1 | 开发中 | PKG-05 | packages/adapters/src/wallet-ledger.ts | packages/adapters/tests/wallet-ledger.test.ts | TR-000065 |
| A5-23 | 余额的用途 | R1 | 开发中 | PKG-05 | packages/adapters/src/wallet-ledger.ts | packages/adapters/tests/wallet-ledger.test.ts | TR-000065 |
| A5-24 | 第三方按次费用 | R1 | 开发中 | PKG-05 | packages/adapters/src/wallet-ledger.ts | packages/adapters/tests/wallet-ledger.test.ts | TR-000065 |
| A5-25 | 计费系统 | R1 | 开发中 | PKG-05 | packages/adapters/src/wallet-ledger.ts | packages/adapters/tests/wallet-ledger.test.ts | TR-000065 |

## A6 通知中心

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| A6-01 | 渠道 | R1 | 开发中 | PKG-10 | packages/crm-inquiries/src/spam-and-intake.ts<br>packages/crm-inquiries/src/notifications-hub-impl.ts<br>packages/db-repositories/src/extended-sql-repos.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071、TR-000094、TR-000098 |
| A6-02 | 网页推送 | R1 | 计划中 | PKG-10 | packages/crm-inquiries/src/spam-and-intake.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |
| A6-03 | 事件目录 | R1 | 开发中 | PKG-10 | packages/crm-inquiries/src/spam-and-intake.ts<br>packages/crm-inquiries/src/notifications-hub-impl.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071、TR-000094 |
| A6-04 | 个人偏好 | R1 | 开发中 | PKG-10 | packages/crm-inquiries/src/spam-and-intake.ts<br>packages/crm-inquiries/src/notifications-hub-impl.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071、TR-000094 |
| A6-05 | 询盘升级 | R1 | 开发中 | PKG-10 | packages/crm-inquiries/src/spam-and-intake.ts<br>packages/crm-inquiries/src/notifications-hub-impl.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071、TR-000094 |
| A6-06 | 送达保障 | R1 | 开发中 | PKG-10 | packages/crm-inquiries/src/spam-and-intake.ts<br>packages/crm-inquiries/src/notifications-hub-impl.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071、TR-000094 |
| A6-07 | 模板 | R1 | 开发中 | PKG-10 | packages/crm-inquiries/src/spam-and-intake.ts<br>packages/transactional-docs/src/index.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071、TR-000089 |
| A6-08 | 一键操作链接 | R2 | 开发中 | PKG-10 | packages/crm-inquiries/src/spam-and-intake.ts<br>packages/crm-inquiries/src/notifications-hub-impl.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071、TR-000094 |
| A6-09 | 摘要 | R2 | 开发中 | PKG-10 | packages/crm-inquiries/src/spam-and-intake.ts<br>packages/crm-inquiries/src/notifications-hub-impl.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071、TR-000094 |
| A6-10 | WhatsApp 通知 | R2 | 开发中 | PKG-10 | packages/crm-inquiries/src/spam-and-intake.ts<br>packages/crm-inquiries/src/notifications-hub-impl.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071、TR-000094 |
| A6-11 | 微信通知 | R2 | 计划中 | PKG-10 | packages/crm-inquiries/src/spam-and-intake.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |
| A6-12 | Zalo 通知 | R3 | 以后再做 |  |  |  |  |
| A6-13 | Telegram 通知 | R2 | 计划中 | PKG-10 | packages/crm-inquiries/src/spam-and-intake.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |
| A6-14 | 实现方式 | R1 | 计划中 | PKG-10 | packages/crm-inquiries/src/spam-and-intake.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |

## A7 帮助与支持

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| A7-01 | 帮助中心 | R1 | 开发中 | PKG-13 | packages/orchestration/src/help-and-diagnostics.ts | packages/orchestration/tests/orchestration.test.ts | TR-000074 |
| A7-02 | 工单 | R1 | 计划中 | PKG-13 | packages/orchestration/src/help-and-diagnostics.ts | packages/orchestration/tests/orchestration.test.ts | TR-000074 |
| A7-03 | 自助诊断 | R1 | 开发中 | PKG-13 | packages/orchestration/src/help-and-diagnostics.ts | packages/orchestration/tests/orchestration.test.ts | TR-000074 |
| A7-04 | AI 助手 | R2 | 开发中 | PKG-13 | packages/orchestration/src/help-and-diagnostics.ts | packages/orchestration/tests/orchestration.test.ts | TR-000074 |
| A7-05 | 状态页 | R1 | 计划中 | PKG-13 | packages/orchestration/src/help-and-diagnostics.ts | packages/orchestration/tests/orchestration.test.ts | TR-000074 |
| A7-06 | 更新日志 | R2 | 计划中 | PKG-13 | packages/orchestration/src/help-and-diagnostics.ts | packages/orchestration/tests/orchestration.test.ts | TR-000074 |
| A7-07 | 反馈 | R1 | 开发中 | PKG-13 | packages/orchestration/src/help-and-diagnostics.ts | packages/orchestration/tests/orchestration.test.ts | TR-000074 |

## B1 资料进件与解析

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| B1-01 | 支持的格式 | R1 | 开发中 | PKG-07 | apps/parser/src/index.ts | apps/parser/tests/parser.test.ts | TR-000067 |
| B1-02 | 上传 | R1 | 开发中 | PKG-07 | apps/parser/src/index.ts<br>packages/storage-and-media/src/index.ts | apps/parser/tests/parser.test.ts | TR-000067、TR-000087 |
| B1-03 | 安全处理 | R1 | 已实现 | PKG-07 | apps/parser/src/index.ts | apps/parser/tests/parser.test.ts | TR-000067 |
| B1-04 | 去重 | R1 | 开发中 | PKG-07 | apps/parser/src/index.ts | apps/parser/tests/parser.test.ts | TR-000067 |
| B1-05 | 文件分类 | R1 | 开发中 | PKG-07 | apps/parser/src/index.ts | apps/parser/tests/parser.test.ts | TR-000067 |
| B1-06 | 版面解析 | R1 | 开发中 | PKG-07 | apps/parser/src/index.ts | apps/parser/tests/parser.test.ts | TR-000067 |
| B1-07 | 文字识别 | R1 | 开发中 | PKG-07 | apps/parser/src/index.ts<br>apps/parser/src/async-ocr-pipeline.ts | apps/parser/tests/parser.test.ts | TR-000067、TR-000096 |
| B1-08 | 事实抽取 | R1 | 已实现 | PKG-07 | apps/parser/src/index.ts | apps/parser/tests/parser.test.ts | TR-000067 |
| B1-09 | 产品表导入 | R1 | 已实现 | PKG-07 | apps/parser/src/index.ts | apps/parser/tests/parser.test.ts | TR-000067 |
| B1-10 | 图片归属 | R1 | 开发中 | PKG-07 | apps/parser/src/index.ts | apps/parser/tests/parser.test.ts | TR-000067 |
| B1-11 | 数据定级 | R1 | 开发中 | PKG-07 | apps/parser/src/index.ts | apps/parser/tests/parser.test.ts | TR-000067 |
| B1-12 | 处理状态 | R1 | 开发中 | PKG-07 | apps/parser/src/index.ts<br>apps/parser/src/async-ocr-pipeline.ts | apps/parser/tests/parser.test.ts | TR-000067、TR-000096 |
| B1-13 | 删除联动 | R1 | 开发中 | PKG-07 | apps/parser/src/index.ts | apps/parser/tests/parser.test.ts | TR-000067 |
| B1-14 | 防提示注入 | R1 | 开发中 | PKG-07 | apps/parser/src/index.ts<br>packages/storage-and-media/src/index.ts | apps/parser/tests/parser.test.ts | TR-000067、TR-000087 |
| B1-15 | 导入器 | R1 | 开发中 | PKG-07 | apps/parser/src/index.ts | apps/parser/tests/parser.test.ts | TR-000067 |

## B2 事实账本

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| B2-01 | 事实结构 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/fact-ledger.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068 |
| B2-02 | 来源类型 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/fact-ledger.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068 |
| B2-03 | 状态 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/fact-ledger.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068 |
| B2-04 | 风险等级 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/fact-ledger.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068 |
| B2-05 | 高风险事实的证据 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/fact-ledger.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068 |
| B2-06 | 原产地声明 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/fact-ledger.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068 |
| B2-07 | 确认界面 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/fact-ledger.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068 |
| B2-08 | 冲突处理 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/fact-ledger.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068 |
| B2-09 | 证书管理 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/fact-ledger.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068 |
| B2-10 | 证书到期 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/fact-ledger.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068 |
| B2-11 | 使用追踪 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/fact-ledger.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068 |
| B2-12 | 发布前校验 | R1 | 已实现 | PKG-08 | packages/catalog-facts/src/fact-ledger.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068 |
| B2-13 | 声明扫描 | R1 | 已实现 | PKG-08 | packages/catalog-facts/src/fact-ledger.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068 |
| B2-14 | 审计与导出 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/fact-ledger.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068 |

## B3 企业与品牌档案

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| B3-01 | 公司档案 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/pim-and-assets.ts<br>packages/catalog-facts/src/brand-profile-impl.ts<br>packages/db-repositories/src/extended-sql-repos.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068、TR-000093、TR-000098 |
| B3-02 | 贸易条款 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/pim-and-assets.ts<br>packages/catalog-facts/src/brand-profile-impl.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068、TR-000093 |
| B3-03 | 联系方式 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/pim-and-assets.ts<br>packages/catalog-facts/src/brand-profile-impl.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068、TR-000093 |
| B3-04 | 品牌标识 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/pim-and-assets.ts<br>packages/catalog-facts/src/brand-profile-impl.ts<br>packages/db-repositories/src/extended-sql-repos.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068、TR-000093、TR-000098 |
| B3-05 | 品牌色与字体 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/pim-and-assets.ts<br>packages/catalog-facts/src/brand-profile-impl.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068、TR-000093 |
| B3-06 | 品牌语气 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/pim-and-assets.ts<br>packages/catalog-facts/src/brand-profile-impl.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068、TR-000093 |
| B3-07 | 公司故事 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/pim-and-assets.ts<br>packages/catalog-facts/src/brand-profile-impl.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068、TR-000093 |
| B3-08 | 工厂与团队图库 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/pim-and-assets.ts<br>packages/catalog-facts/src/brand-profile-impl.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068、TR-000093 |
| B3-09 | 多品牌 | R3 | 以后再做 |  |  |  |  |

## B4 产品信息管理

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| B4-01 | 分类 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/pim-and-assets.ts<br>packages/catalog-facts/src/pim-pro-impl.ts<br>packages/db-repositories/src/extended-sql-repos.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068、TR-000093、TR-000098 |
| B4-02 | 产品主数据 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/pim-and-assets.ts<br>packages/db-repositories/src/extended-sql-repos.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068、TR-000098 |
| B4-03 | 规格变体 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/pim-and-assets.ts<br>packages/catalog-facts/src/pim-pro-impl.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068、TR-000093 |
| B4-04 | 包装与物流信息 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/pim-and-assets.ts<br>packages/catalog-facts/src/pim-pro-impl.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068、TR-000093 |
| B4-05 | 价格展示 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/pim-and-assets.ts<br>packages/catalog-facts/src/pim-pro-impl.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068、TR-000093 |
| B4-06 | 媒体与文件 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/pim-and-assets.ts<br>packages/catalog-facts/src/pim-pro-impl.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068、TR-000093 |
| B4-07 | 多语言文案 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/pim-and-assets.ts<br>packages/catalog-facts/src/pim-pro-impl.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068、TR-000093 |
| B4-08 | 完整度 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/pim-and-assets.ts<br>packages/catalog-facts/src/pim-pro-impl.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068、TR-000093 |
| B4-09 | 批量操作 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/pim-and-assets.ts<br>packages/catalog-facts/src/pim-pro-impl.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068、TR-000093 |
| B4-10 | 关联 | R2 | 开发中 | PKG-08 | packages/catalog-facts/src/pim-and-assets.ts<br>packages/catalog-facts/src/pim-pro-impl.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068、TR-000093 |
| B4-11 | 目标市场认证提示 | R1 | 已实现 | PKG-08 | packages/catalog-facts/src/pim-and-assets.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068 |
| B4-12 | 规格书生成 | R2 | 开发中 | PKG-08 | packages/catalog-facts/src/pim-and-assets.ts<br>packages/catalog-facts/src/pim-pro-impl.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068、TR-000093 |
| B4-13 | 版本历史 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/pim-and-assets.ts<br>packages/catalog-facts/src/pim-pro-impl.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068、TR-000093 |

## B5 素材库

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| B5-01 | 素材来源标记 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/pim-and-assets.ts<br>packages/db-repositories/src/extended-sql-repos.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068、TR-000098 |
| B5-02 | 派生图 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/pim-and-assets.ts<br>packages/catalog-facts/src/media-studio-impl.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068、TR-000093 |
| B5-03 | 替代文本 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/pim-and-assets.ts<br>packages/catalog-facts/src/media-studio-impl.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068、TR-000093 |
| B5-04 | 基础修图 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/pim-and-assets.ts<br>packages/catalog-facts/src/media-studio-impl.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068、TR-000093 |
| B5-05 | 场景合成 | R2 | 开发中 | PKG-08 | packages/catalog-facts/src/pim-and-assets.ts<br>packages/catalog-facts/src/media-studio-impl.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068、TR-000093 |
| B5-06 | 内容凭证 | R2 | 开发中 | PKG-08 | packages/catalog-facts/src/pim-and-assets.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068 |
| B5-07 | 侵权提示 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/pim-and-assets.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068 |
| B5-08 | 视频处理 | R2 | 开发中 | PKG-08 | packages/catalog-facts/src/pim-and-assets.ts<br>packages/catalog-facts/src/media-studio-impl.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068、TR-000093 |
| B5-09 | 检索与清理 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/pim-and-assets.ts<br>packages/catalog-facts/src/media-studio-impl.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068、TR-000093 |

## B6 行业包：灯饰与小家电全品类

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| B6-01 | 属性字典分三层 | R1 | 已实现 | PKG-01 | packages/industry-packs/src/engine.ts | packages/industry-packs/tests/industry-packs.test.ts | TR-000058 |
| B6-02 | 灯饰全品类 | R1 | 已实现 | PKG-01 | packages/industry-packs/src/engine.ts | packages/industry-packs/tests/industry-packs.test.ts | TR-000058 |
| B6-03 | 小家电全品类 | R1 | 已实现 | PKG-01 | packages/industry-packs/src/engine.ts | packages/industry-packs/tests/industry-packs.test.ts | TR-000058 |
| B6-04 | 认证矩阵 | R1 | 已实现 | PKG-01 | packages/industry-packs/src/engine.ts | packages/industry-packs/tests/industry-packs.test.ts | TR-000058 |
| B6-05 | 声明措辞规则 | R1 | 已实现 | PKG-01 | packages/industry-packs/src/engine.ts | packages/industry-packs/tests/industry-packs.test.ts | TR-000058 |
| B6-06 | 声明风险高的品类 | R1 | 已实现 | PKG-01 | packages/industry-packs/src/engine.ts | packages/industry-packs/tests/industry-packs.test.ts | TR-000058 |
| B6-07 | 自定义属性 | R1 | 开发中 | PKG-01 | packages/industry-packs/src/engine.ts | packages/industry-packs/tests/industry-packs.test.ts | TR-000058 |
| B6-08 | 建设顺序 | R1 | 已实现 | PKG-01 | packages/industry-packs/src/engine.ts | packages/industry-packs/tests/industry-packs.test.ts | TR-000058 |
| B6-09 | 未经评估的品类 | R2 | 已实现 | PKG-01 | packages/industry-packs/src/engine.ts | packages/industry-packs/tests/industry-packs.test.ts | TR-000058 |
| B6-10 | 页面与区块预设 | R1 | 已实现 | PKG-01 | packages/industry-packs/src/engine.ts | packages/industry-packs/tests/industry-packs.test.ts | TR-000058 |
| B6-11 | 询价表单字段 | R1 | 已实现 | PKG-01 | packages/industry-packs/src/engine.ts | packages/industry-packs/tests/industry-packs.test.ts | TR-000058 |
| B6-12 | 术语种子 | R1 | 已实现 | PKG-01 | packages/industry-packs/src/engine.ts | packages/industry-packs/tests/industry-packs.test.ts | TR-000058 |
| B6-13 | 社媒内容支柱 | R2 | 已实现 | PKG-01 | packages/industry-packs/src/engine.ts | packages/industry-packs/tests/industry-packs.test.ts | TR-000058 |
| B6-14 | 评估集 | R1 | 开发中 | PKG-01 | packages/industry-packs/src/engine.ts | packages/industry-packs/tests/industry-packs.test.ts | TR-000058 |
| B6-15 | 版本与发布 | R1 | 已实现 | PKG-01 | packages/industry-packs/src/engine.ts | packages/industry-packs/tests/industry-packs.test.ts | TR-000058 |

## B7 术语库与翻译记忆

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| B7-01 | 术语 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/glossary.ts<br>packages/db-repositories/src/extended-sql-repos.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068、TR-000098 |
| B7-02 | 禁译词 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/glossary.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068 |
| B7-03 | 强制使用 | R1 | 开发中 | PKG-08 | packages/catalog-facts/src/glossary.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068 |
| B7-04 | 翻译记忆 | R2 | 开发中 | PKG-08 | packages/catalog-facts/src/glossary.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068 |
| B7-05 | 变更联动 | R2 | 开发中 | PKG-08 | packages/catalog-facts/src/glossary.ts<br>packages/site-engine/src/domain-health-and-batch-patch.ts | packages/catalog-facts/tests/catalog-facts.test.ts | TR-000068、TR-000096 |

## C1 站点配置与组件库

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| C1-01 | 配置结构 | R1 | 已实现 | PKG-16 | apps/renderer/src/extended-blocks.ts | apps/renderer/tests/renderer.test.ts | TR-000078 |
| C1-02 | 单一结构定义 | R1 | 已实现 | PKG-16 | apps/renderer/src/extended-blocks.ts | apps/renderer/tests/renderer.test.ts | TR-000078 |
| C1-03 | 事实引用 | R1 | 已实现 | PKG-16 | apps/renderer/src/extended-blocks.ts | apps/renderer/tests/renderer.test.ts | TR-000078 |
| C1-04 | 主题 | R1 | 已实现 | PKG-16 | apps/renderer/src/extended-blocks.ts | apps/renderer/tests/renderer.test.ts | TR-000078 |
| C1-05 | 组件要求 | R1 | 开发中 | PKG-16 | apps/renderer/src/extended-blocks.ts | apps/renderer/tests/renderer.test.ts | TR-000078 |
| C1-06 | 必需区块 | R1 | 已实现 | PKG-16 | apps/renderer/src/extended-blocks.ts | apps/renderer/tests/renderer.test.ts | TR-000078 |
| C1-07 | 不允许自定义代码 | R1 | 开发中 | PKG-16 | apps/renderer/src/extended-blocks.ts | apps/renderer/tests/renderer.test.ts | TR-000078 |
| C1-08 | 组件版本与迁移 | R1 | 已实现 | PKG-16 | apps/renderer/src/extended-blocks.ts | apps/renderer/tests/renderer.test.ts | TR-000078 |
| C1-09 | 视觉回归 | R1 | 已实现 | PKG-16 | apps/renderer/src/extended-blocks.ts | apps/renderer/tests/renderer.test.ts | TR-000078 |

## C2 AI 建站

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| C2-01 | 输入 | R1 | 开发中 | PKG-09 | packages/site-engine/src/index.ts<br>packages/site-engine/src/release-and-ai-builder.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069、TR-000091 |
| C2-02 | 站点规划 | R1 | 开发中 | PKG-09 | packages/site-engine/src/index.ts<br>packages/site-engine/src/release-and-ai-builder.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069、TR-000091 |
| C2-03 | 页面生成 | R1 | 开发中 | PKG-09 | packages/site-engine/src/index.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C2-04 | 默认页面集 | R1 | 开发中 | PKG-09 | packages/site-engine/src/index.ts<br>packages/site-engine/src/release-and-ai-builder.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069、TR-000091 |
| C2-05 | 产品页用模板 | R1 | 开发中 | PKG-09 | packages/site-engine/src/index.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C2-06 | 无素材不造假 | R1 | 开发中 | PKG-09 | packages/site-engine/src/index.ts<br>packages/site-engine/src/release-and-ai-builder.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069、TR-000091 |
| C2-07 | 素材匹配 | R1 | 开发中 | PKG-09 | packages/site-engine/src/index.ts<br>packages/site-engine/src/release-and-ai-builder.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069、TR-000091 |
| C2-08 | 文案 | R1 | 开发中 | PKG-09 | packages/site-engine/src/index.ts<br>packages/site-engine/src/release-and-ai-builder.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069、TR-000091 |
| C2-09 | 生成后自检 | R1 | 开发中 | PKG-09 | packages/site-engine/src/index.ts<br>packages/site-engine/src/release-and-ai-builder.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069、TR-000091 |
| C2-10 | 多版式 | R1 | 开发中 | PKG-09 | packages/site-engine/src/index.ts<br>packages/site-engine/src/release-and-ai-builder.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069、TR-000091 |
| C2-11 | 局部重新生成 | R1 | 计划中 | PKG-09 | packages/site-engine/src/index.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C2-12 | 预算 | R1 | 开发中 | PKG-09 | packages/site-engine/src/index.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |

## C3 可视化编辑器

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| C3-01 | 桌面拖拽 | R1 | 开发中 | PKG-22 | packages/editor-engine/src/index.ts | packages/editor-engine/tests/editor-engine.test.ts | TR-000084 |
| C3-02 | 手机简易模式 | R1 | 开发中 | PKG-22 | packages/editor-engine/src/index.ts | packages/editor-engine/tests/editor-engine.test.ts | TR-000084 |
| C3-03 | 事实绑定字段 | R1 | 开发中 | PKG-22 | packages/editor-engine/src/index.ts | packages/editor-engine/tests/editor-engine.test.ts | TR-000084 |
| C3-04 | 素材选择器 | R1 | 开发中 | PKG-22 | packages/editor-engine/src/index.ts | packages/editor-engine/tests/editor-engine.test.ts | TR-000084 |
| C3-05 | 权限 | R1 | 开发中 | PKG-22 | packages/editor-engine/src/index.ts | packages/editor-engine/tests/editor-engine.test.ts | TR-000084 |
| C3-06 | 自动保存 | R1 | 开发中 | PKG-22 | packages/editor-engine/src/index.ts | packages/editor-engine/tests/editor-engine.test.ts | TR-000084 |
| C3-07 | 编辑锁 | R1 | 开发中 | PKG-22 | packages/editor-engine/src/index.ts | packages/editor-engine/tests/editor-engine.test.ts | TR-000084 |
| C3-08 | 撤销与历史 | R1 | 开发中 | PKG-22 | packages/editor-engine/src/index.ts | packages/editor-engine/tests/editor-engine.test.ts | TR-000084 |
| C3-09 | 预览 | R1 | 开发中 | PKG-22 | packages/editor-engine/src/index.ts | packages/editor-engine/tests/editor-engine.test.ts | TR-000084 |
| C3-10 | 页面管理 | R1 | 开发中 | PKG-22 | packages/editor-engine/src/index.ts | packages/editor-engine/tests/editor-engine.test.ts | TR-000084 |
| C3-11 | 全局样式 | R1 | 开发中 | PKG-22 | packages/editor-engine/src/index.ts | packages/editor-engine/tests/editor-engine.test.ts | TR-000084 |
| C3-12 | 表单设置 | R1 | 开发中 | PKG-22 | packages/editor-engine/src/index.ts | packages/editor-engine/tests/editor-engine.test.ts | TR-000084 |
| C3-13 | 实时提示 | R1 | 开发中 | PKG-22 | packages/editor-engine/src/index.ts | packages/editor-engine/tests/editor-engine.test.ts | TR-000084 |
| C3-14 | 行内 AI | R1 | 开发中 | PKG-22 | packages/editor-engine/src/index.ts | packages/editor-engine/tests/editor-engine.test.ts | TR-000084 |
| C3-15 | 多语言编辑 | R2 | 开发中 | PKG-22 | packages/editor-engine/src/index.ts | packages/editor-engine/tests/editor-engine.test.ts | TR-000084 |

## C4 AI 对话改站

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| C4-01 | 指令入口 | R1 | 开发中 | PKG-09 | packages/site-engine/src/patch-and-seo.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C4-02 | 意图识别 | R1 | 已实现 | PKG-09 | packages/site-engine/src/patch-and-seo.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C4-03 | 输出是补丁 | R1 | 开发中 | PKG-09 | packages/site-engine/src/patch-and-seo.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C4-04 | 先看后应用 | R1 | 开发中 | PKG-09 | packages/site-engine/src/patch-and-seo.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C4-05 | 不能碰事实值 | R1 | 开发中 | PKG-09 | packages/site-engine/src/patch-and-seo.ts<br>packages/site-engine/src/domain-health-and-batch-patch.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069、TR-000096 |
| C4-06 | 不能发布 | R1 | 开发中 | PKG-09 | packages/site-engine/src/patch-and-seo.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C4-07 | 批量指令 | R1 | 开发中 | PKG-09 | packages/site-engine/src/patch-and-seo.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C4-08 | 失败处理 | R1 | 开发中 | PKG-09 | packages/site-engine/src/patch-and-seo.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C4-09 | 记录 | R1 | 开发中 | PKG-09 | packages/site-engine/src/patch-and-seo.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C4-10 | 语音输入 | R3 | 以后再做 |  |  |  |  |

## C5 多语言与本地化

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| C5-01 | 语言结构 | R1 | 已实现 | PKG-09 | packages/site-engine/src/patch-and-seo.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C5-02 | 语言清单 | R2 | 已实现 | PKG-09 | packages/site-engine/src/patch-and-seo.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C5-03 | 翻译流程 | R2 | 已实现 | PKG-09 | packages/site-engine/src/patch-and-seo.ts<br>apps/renderer/src/compiler.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069、TR-000091 |
| C5-04 | 地址结构 | R2 | 开发中 | PKG-09 | packages/site-engine/src/patch-and-seo.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C5-05 | 翻译状态 | R2 | 开发中 | PKG-09 | packages/site-engine/src/patch-and-seo.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C5-06 | 质量检查 | R2 | 开发中 | PKG-09 | packages/site-engine/src/patch-and-seo.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C5-07 | 从右到左 | R3 | 以后再做 |  |  |  |  |
| C5-08 | 法律页面 | R2 | 开发中 | PKG-09 | packages/site-engine/src/patch-and-seo.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C5-09 | R1 的三个语言版本 | R1 | 开发中 | PKG-09 | packages/site-engine/src/patch-and-seo.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |

## C6 发布、版本与自动质检

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| C6-01 | 发布流程 | R1 | 开发中 | PKG-01 | packages/guards/src/c6-release-qa.ts | packages/guards/tests/guards.test.ts<br>packages/guards/tests/c6-release-qa.test.ts | TR-000059 |
| C6-02 | 阻断项 | R1 | 已实现 | PKG-01 | packages/guards/src/c6-release-qa.ts | packages/guards/tests/c6-release-qa.test.ts | TR-000059 |
| C6-03 | 警告项 | R1 | 已实现 | PKG-01 | packages/guards/src/c6-release-qa.ts | packages/guards/tests/c6-release-qa.test.ts | TR-000059 |
| C6-04 | 质检报告 | R1 | 开发中 | PKG-01 | packages/guards/src/c6-release-qa.ts | packages/guards/tests/c6-release-qa.test.ts | TR-000059 |
| C6-05 | 谁来发布 | R1 | 已实现 | PKG-01 | packages/guards/src/c6-release-qa.ts | packages/guards/tests/c6-release-qa.test.ts | TR-000059 |
| C6-06 | 自动同步类发布 | R2 | 开发中 | PKG-01 | packages/guards/src/c6-release-qa.ts | packages/guards/tests/c6-release-qa.test.ts | TR-000059 |
| C6-07 | 不可变版本 | R1 | 开发中 | PKG-01 | packages/guards/src/c6-release-qa.ts<br>packages/site-engine/src/release-and-ai-builder.ts | packages/guards/tests/c6-release-qa.test.ts | TR-000059、TR-000091 |
| C6-08 | 回滚 | R1 | 已实现 | PKG-01 | packages/guards/src/c6-release-qa.ts | packages/guards/tests/c6-release-qa.test.ts | TR-000059 |
| C6-09 | 失败自愈 | R1 | 开发中 | PKG-01 | packages/guards/src/c6-release-qa.ts<br>packages/site-engine/src/release-and-ai-builder.ts | packages/guards/tests/c6-release-qa.test.ts | TR-000059、TR-000091 |
| C6-10 | 定时发布 | R2 | 开发中 | PKG-01 | packages/guards/src/c6-release-qa.ts | packages/guards/tests/c6-release-qa.test.ts | TR-000059 |
| C6-11 | 变更摘要 | R1 | 开发中 | PKG-01 | packages/guards/src/c6-release-qa.ts<br>packages/site-engine/src/release-and-ai-builder.ts | packages/guards/tests/c6-release-qa.test.ts | TR-000059、TR-000091 |
| C6-12 | 增量构建 | R2 | 已实现 | PKG-01 | packages/guards/src/c6-release-qa.ts<br>apps/renderer/src/incremental.ts | packages/guards/tests/c6-release-qa.test.ts | TR-000059、TR-000091 |

## C7 买家站点渲染与托管

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| C7-01 | 渲染 | R1 | 已实现 | PKG-16 | apps/renderer/src/compiler.ts | apps/renderer/tests/renderer.test.ts | TR-000078 |
| C7-02 | 存储 | R1 | 开发中 | PKG-16 | apps/renderer/src/compiler.ts | apps/renderer/tests/renderer.test.ts | TR-000078 |
| C7-03 | 路由 Worker | R1 | 开发中 | PKG-16 | apps/renderer/src/compiler.ts | apps/renderer/tests/renderer.test.ts | TR-000078 |
| C7-04 | 安全响应头 | R1 | 已实现 | PKG-16 | apps/renderer/src/compiler.ts | apps/renderer/tests/renderer.test.ts | TR-000078 |
| C7-05 | 域隔离 | R1 | 已实现 | PKG-16 | apps/renderer/src/compiler.ts | apps/renderer/tests/renderer.test.ts | TR-000078 |
| C7-06 | 买家端接口 | R1 | 已实现 | PKG-16 | apps/renderer/src/compiler.ts | apps/renderer/tests/renderer.test.ts | TR-000078 |
| C7-07 | 图片 | R1 | 已实现 | PKG-16 | apps/renderer/src/compiler.ts | apps/renderer/tests/renderer.test.ts | TR-000078 |
| C7-08 | 性能预算 | R1 | 开发中 | PKG-16 | apps/renderer/src/compiler.ts | apps/renderer/tests/renderer.test.ts | TR-000078 |
| C7-09 | 站点状态 | R1 | 已实现 | PKG-16 | apps/renderer/src/compiler.ts | apps/renderer/tests/renderer.test.ts | TR-000078 |
| C7-10 | 站内搜索 | R2 | 已实现 | PKG-16 | apps/renderer/src/compiler.ts | apps/renderer/tests/renderer.test.ts | TR-000078 |
| C7-11 | 监控 | R1 | 计划中 | PKG-16 | apps/renderer/src/compiler.ts | apps/renderer/tests/renderer.test.ts | TR-000078 |
| C7-12 | 预览环境 | R1 | 已实现 | PKG-16 | apps/renderer/src/compiler.ts | apps/renderer/tests/renderer.test.ts | TR-000078 |

## C8 域名与证书

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| C8-01 | 平台子域名 | R1 | 开发中 | PKG-09 | packages/site-engine/src/domains.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C8-02 | 绑定自有域名 | R1 | 开发中 | PKG-09 | packages/site-engine/src/domains.ts<br>packages/db-repositories/src/extended-sql-repos.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069、TR-000098 |
| C8-03 | 接入指引 | R1 | 开发中 | PKG-09 | packages/site-engine/src/domains.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C8-04 | 所有权验证 | R1 | 开发中 | PKG-09 | packages/site-engine/src/domains.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C8-05 | 域名商识别 | R1 | 开发中 | PKG-09 | packages/site-engine/src/domains.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C8-06 | 状态轮询 | R1 | 开发中 | PKG-09 | packages/site-engine/src/domains.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C8-07 | 主域与跳转 | R1 | 开发中 | PKG-09 | packages/site-engine/src/domains.ts<br>packages/site-engine/src/domain-health-and-batch-patch.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069、TR-000096 |
| C8-08 | 解绑与清理 | R1 | 开发中 | PKG-09 | packages/site-engine/src/domains.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C8-09 | 健康监控 | R2 | 开发中 | PKG-09 | packages/site-engine/src/domains.ts<br>packages/site-engine/src/domain-health-and-batch-patch.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069、TR-000096 |
| C8-10 | 安全检查 | R1 | 开发中 | PKG-09 | packages/site-engine/src/domains.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C8-11 | 数量与成本 | R1 | 计划中 | PKG-09 | packages/site-engine/src/domains.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C8-12 | 邮件解析 | R1 | 开发中 | PKG-09 | packages/site-engine/src/domains.ts<br>packages/site-engine/src/domain-health-and-batch-patch.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069、TR-000096 |
| C8-13 | 企业邮箱指引 | R1 | 开发中 | PKG-09 | packages/site-engine/src/domains.ts<br>packages/site-engine/src/domain-health-and-batch-patch.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069、TR-000096 |

## C9 搜索与 AI 搜索可见性

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| C9-01 | 基础项 | R1 | 已实现 | PKG-09 | packages/site-engine/src/patch-and-seo.ts<br>apps/renderer/src/compiler.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069、TR-000091 |
| C9-02 | 结构化数据 | R1 | 已实现 | PKG-09 | packages/site-engine/src/patch-and-seo.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C9-03 | 分享卡片 | R1 | 已实现 | PKG-09 | packages/site-engine/src/patch-and-seo.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C9-04 | 面向 AI 搜索 | R1 | 已实现 | PKG-09 | packages/site-engine/src/patch-and-seo.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C9-05 | 不批量造页 | R1 | 开发中 | PKG-09 | packages/site-engine/src/patch-and-seo.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C9-06 | 跨租户相似度 | R2 | 计划中 | PKG-09 | packages/site-engine/src/patch-and-seo.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C9-07 | 站长工具 | R2 | 已实现 | PKG-09 | packages/site-engine/src/patch-and-seo.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C9-08 | 收录与查询数据 | R3 | 以后再做 |  |  |  |  |
| C9-09 | 主动推送 | R2 | 已实现 | PKG-09 | packages/site-engine/src/patch-and-seo.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |

## C10 合规组件与法律页面

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| C10-01 | 法律页面生成 | R1 | 已实现 | PKG-09 | packages/site-engine/src/edge-serving.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C10-02 | Cookie 同意 | R1 | 已实现 | PKG-09 | packages/site-engine/src/edge-serving.ts<br>apps/renderer/src/compiler.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069、TR-000091 |
| C10-03 | 表单同意 | R1 | 已实现 | PKG-09 | packages/site-engine/src/edge-serving.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C10-04 | AI 标注 | R2 | 开发中 | PKG-09 | packages/site-engine/src/edge-serving.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C10-05 | 举报入口 | R1 | 开发中 | PKG-09 | packages/site-engine/src/edge-serving.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C10-06 | 数据主体请求 | R2 | 开发中 | PKG-09 | packages/site-engine/src/edge-serving.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C10-07 | 公司信息页 | R2 | 已实现 | PKG-09 | packages/site-engine/src/edge-serving.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |
| C10-08 | 无障碍声明 | R2 | 开发中 | PKG-09 | packages/site-engine/src/edge-serving.ts | packages/site-engine/tests/site-engine.test.ts | TR-000069 |

## D1 询盘入口

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| D1-01 | 入口 | R1 | 开发中 | PKG-10 | packages/crm-inquiries/src/spam-and-intake.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |
| D1-02 | 询盘车 | R2 | 开发中 | PKG-10 | packages/crm-inquiries/src/spam-and-intake.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |
| D1-03 | 附件 | R1 | 开发中 | PKG-10 | packages/crm-inquiries/src/spam-and-intake.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |
| D1-04 | 反垃圾 | R1 | 开发中 | PKG-10 | packages/crm-inquiries/src/spam-and-intake.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |
| D1-05 | 来源归因 | R1 | 开发中 | PKG-10 | packages/crm-inquiries/src/spam-and-intake.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |
| D1-06 | 可靠投递 | R1 | 开发中 | PKG-10 | packages/crm-inquiries/src/spam-and-intake.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |
| D1-07 | 每日自测 | R1 | 开发中 | PKG-10 | packages/crm-inquiries/src/spam-and-intake.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |
| D1-08 | 买家回执 | R1 | 开发中 | PKG-10 | packages/crm-inquiries/src/spam-and-intake.ts<br>packages/transactional-docs/src/index.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071、TR-000089 |
| D1-09 | 信息补全 | R1 | 已实现 | PKG-10 | packages/crm-inquiries/src/spam-and-intake.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |
| D1-10 | 质量评分 | R1 | 开发中 | PKG-10 | packages/crm-inquiries/src/spam-and-intake.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |
| D1-11 | WhatsApp 记录 | R1 | 计划中 | PKG-10 | packages/crm-inquiries/src/spam-and-intake.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |
| D1-12 | 最少收集 | R1 | 计划中 | PKG-10 | packages/crm-inquiries/src/spam-and-intake.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |

## D2 询盘收件箱

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| D2-01 | 列表与筛选 | R1 | 开发中 | PKG-10 | packages/crm-inquiries/src/inbox-and-reply.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |
| D2-02 | 详情 | R1 | 开发中 | PKG-10 | packages/crm-inquiries/src/inbox-and-reply.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |
| D2-03 | 状态 | R1 | 开发中 | PKG-10 | packages/crm-inquiries/src/inbox-and-reply.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |
| D2-04 | 分配 | R1 | 开发中 | PKG-10 | packages/crm-inquiries/src/inbox-and-reply.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |
| D2-05 | 响应计时 | R1 | 开发中 | PKG-10 | packages/crm-inquiries/src/inbox-and-reply.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |
| D2-06 | 内部协作 | R1 | 开发中 | PKG-10 | packages/crm-inquiries/src/inbox-and-reply.ts<br>packages/crm-inquiries/src/reply-assistant-impl.ts<br>packages/db-repositories/src/extended-sql-repos.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071、TR-000094、TR-000098 |
| D2-07 | 合并重复 | R1 | 开发中 | PKG-10 | packages/crm-inquiries/src/inbox-and-reply.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |
| D2-08 | 个人数据保护 | R1 | 开发中 | PKG-10 | packages/crm-inquiries/src/inbox-and-reply.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |
| D2-09 | 快捷操作 | R1 | 开发中 | PKG-10 | packages/crm-inquiries/src/inbox-and-reply.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |
| D2-10 | 导出 | R1 | 开发中 | PKG-10 | packages/crm-inquiries/src/inbox-and-reply.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |
| D2-11 | 保留期限 | R1 | 计划中 | PKG-10 | packages/crm-inquiries/src/inbox-and-reply.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |
| D2-12 | 实现与多渠道汇入 | R1 | 计划中 | PKG-10 | packages/crm-inquiries/src/inbox-and-reply.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |

## D3 回复助手与邮件通道

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| D3-01 | 起草回复 | R1 | 开发中 | PKG-20 | packages/webhooks-and-channels/src/hub.ts | packages/webhooks-and-channels/tests/webhooks-and-channels.test.ts | TR-000079 |
| D3-02 | 不替商户承诺 | R1 | 开发中 | PKG-20 | packages/webhooks-and-channels/src/hub.ts<br>packages/crm-inquiries/src/reply-assistant-impl.ts | packages/webhooks-and-channels/tests/webhooks-and-channels.test.ts | TR-000079、TR-000094 |
| D3-03 | 多种语气 | R1 | 开发中 | PKG-20 | packages/webhooks-and-channels/src/hub.ts<br>packages/crm-inquiries/src/reply-assistant-impl.ts | packages/webhooks-and-channels/tests/webhooks-and-channels.test.ts | TR-000079、TR-000094 |
| D3-04 | 发送方式一 | R1 | 开发中 | PKG-20 | packages/webhooks-and-channels/src/hub.ts<br>packages/crm-inquiries/src/reply-assistant-impl.ts | packages/webhooks-and-channels/tests/webhooks-and-channels.test.ts | TR-000079、TR-000094 |
| D3-05 | 发送方式二 | R1 | 已实现 | PKG-20 | packages/webhooks-and-channels/src/hub.ts | packages/webhooks-and-channels/tests/webhooks-and-channels.test.ts | TR-000079 |
| D3-06 | 人工确认 | R1 | 开发中 | PKG-20 | packages/webhooks-and-channels/src/hub.ts<br>packages/crm-inquiries/src/reply-assistant-impl.ts | packages/webhooks-and-channels/tests/webhooks-and-channels.test.ts | TR-000079、TR-000094 |
| D3-07 | 模板 | R1 | 开发中 | PKG-20 | packages/webhooks-and-channels/src/hub.ts<br>packages/crm-inquiries/src/reply-assistant-impl.ts | packages/webhooks-and-channels/tests/webhooks-and-channels.test.ts | TR-000079、TR-000094 |
| D3-08 | 附件 | R2 | 开发中 | PKG-20 | packages/webhooks-and-channels/src/hub.ts<br>packages/crm-inquiries/src/reply-assistant-impl.ts | packages/webhooks-and-channels/tests/webhooks-and-channels.test.ts | TR-000079、TR-000094 |
| D3-09 | 跟进提醒 | R2 | 开发中 | PKG-20 | packages/webhooks-and-channels/src/hub.ts<br>packages/crm-inquiries/src/reply-assistant-impl.ts | packages/webhooks-and-channels/tests/webhooks-and-channels.test.ts | TR-000079、TR-000094 |
| D3-10 | 发送保护 | R1 | 开发中 | PKG-20 | packages/webhooks-and-channels/src/hub.ts | packages/webhooks-and-channels/tests/webhooks-and-channels.test.ts | TR-000079 |
| D3-11 | 回复回流 | R2 | 计划中 | PKG-20 | packages/webhooks-and-channels/src/hub.ts | packages/webhooks-and-channels/tests/webhooks-and-channels.test.ts | TR-000079 |
| D3-12 | 连接商户邮箱 | R4 | 以后再做 |  |  |  |  |

## D4 客户与线索

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| D4-01 | 联系人与公司 | R1 | 开发中 | PKG-10 | packages/crm-inquiries/src/inbox-and-reply.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |
| D4-02 | 商机 | R2 | 开发中 | PKG-10 | packages/crm-inquiries/src/inbox-and-reply.ts<br>packages/crm-inquiries/src/crm-contacts-impl.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071、TR-000094 |
| D4-03 | 时间线 | R2 | 开发中 | PKG-10 | packages/crm-inquiries/src/inbox-and-reply.ts<br>packages/crm-inquiries/src/crm-contacts-impl.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071、TR-000094 |
| D4-04 | 任务与提醒 | R2 | 开发中 | PKG-10 | packages/crm-inquiries/src/inbox-and-reply.ts<br>packages/crm-inquiries/src/crm-contacts-impl.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071、TR-000094 |
| D4-05 | 分组与标签 | R2 | 开发中 | PKG-10 | packages/crm-inquiries/src/inbox-and-reply.ts<br>packages/crm-inquiries/src/crm-contacts-impl.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071、TR-000094 |
| D4-06 | 导入 | R2 | 开发中 | PKG-10 | packages/crm-inquiries/src/inbox-and-reply.ts<br>packages/crm-inquiries/src/crm-contacts-impl.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071、TR-000094 |
| D4-07 | 名片识别 | R3 | 以后再做 |  |  |  |  |
| D4-08 | 数据权利 | R2 | 开发中 | PKG-10 | packages/crm-inquiries/src/inbox-and-reply.ts<br>packages/crm-inquiries/src/crm-contacts-impl.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071、TR-000094 |

## D5 站点 AI 客服

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| D5-01 | 聊天窗 | R2 | 开发中 | PKG-10 | packages/crm-inquiries/src/storefront-chat.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |
| D5-02 | 留资引导 | R2 | 开发中 | PKG-10 | packages/crm-inquiries/src/storefront-chat.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |
| D5-03 | 边界 | R2 | 开发中 | PKG-10 | packages/crm-inquiries/src/storefront-chat.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |
| D5-04 | 模型 | R2 | 开发中 | PKG-10 | packages/crm-inquiries/src/storefront-chat.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |
| D5-05 | 防滥用 | R2 | 开发中 | PKG-10 | packages/crm-inquiries/src/storefront-chat.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |
| D5-06 | 人工接管 | R2 | 计划中 | PKG-10 | packages/crm-inquiries/src/storefront-chat.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |
| D5-07 | WhatsApp 接入 | R2 | 计划中 | PKG-10 | packages/crm-inquiries/src/storefront-chat.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |
| D5-08 | 会话中枢 | R2 | 计划中 | PKG-10 | packages/crm-inquiries/src/storefront-chat.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |
| D5-09 | 计费 | R2 | 开发中 | PKG-10 | packages/crm-inquiries/src/storefront-chat.ts | packages/crm-inquiries/tests/crm-inquiries.test.ts | TR-000071 |

## D6 展会与线下

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| D6-01 | 展会记录 | R4 | 以后再做 |  |  |  |  |
| D6-02 | 展位落地页 | R4 | 以后再做 |  |  |  |  |
| D6-03 | 名片批量识别 | R4 | 以后再做 |  |  |  |  |
| D6-04 | 会后跟进 | R4 | 以后再做 |  |  |  |  |

## E1 报价单与形式发票

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| E1-01 | 报价内容 | R2 | 开发中 | PKG-11 | packages/trade-payments/src/payout-and-quotes.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E1-02 | 样品单 | R2 | 开发中 | PKG-11 | packages/trade-payments/src/payout-and-quotes.ts<br>packages/catalog-facts/src/brand-profile-impl.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072、TR-000093 |
| E1-03 | AI 预填 | R2 | 开发中 | PKG-11 | packages/trade-payments/src/payout-and-quotes.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E1-04 | 人工批准 | R2 | 开发中 | PKG-11 | packages/trade-payments/src/payout-and-quotes.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E1-05 | 单据生成 | R2 | 开发中 | PKG-11 | packages/trade-payments/src/payout-and-quotes.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E1-06 | 在线查看 | R2 | 开发中 | PKG-11 | packages/trade-payments/src/payout-and-quotes.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E1-07 | 版本 | R2 | 开发中 | PKG-11 | packages/trade-payments/src/payout-and-quotes.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E1-08 | 形式发票上的收款信息 | R2 | 开发中 | PKG-11 | packages/trade-payments/src/payout-and-quotes.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E1-09 | 状态 | R2 | 开发中 | PKG-11 | packages/trade-payments/src/payout-and-quotes.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E1-10 | 条款模板 | R2 | 开发中 | PKG-11 | packages/trade-payments/src/payout-and-quotes.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E1-11 | 不代算税费 | R2 | 开发中 | PKG-11 | packages/trade-payments/src/payout-and-quotes.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |

## E2 支付机构连接

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| E2-01 | 前置条件 | R2 | 开发中 | PKG-11 | packages/trade-payments/src/payout-and-quotes.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E2-02 | 新加坡、马来西亚 | R2 | 计划中 | PKG-11 | packages/trade-payments/src/payout-and-quotes.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E2-03 | Airwallex | R2 | 开发中 | PKG-11 | packages/trade-payments/src/payout-and-quotes.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E2-04 | Stripe | R2 | 计划中 | PKG-11 | packages/trade-payments/src/payout-and-quotes.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E2-05 | 银行转账 | R2 | 开发中 | PKG-11 | packages/trade-payments/src/payout-and-quotes.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E2-06 | 连接方式 | R2 | 计划中 | PKG-11 | packages/trade-payments/src/payout-and-quotes.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E2-07 | 能力同步 | R2 | 已实现 | PKG-11 | packages/trade-payments/src/payout-and-quotes.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E2-08 | 收款账户指纹 | R2 | 开发中 | PKG-11 | packages/trade-payments/src/payout-and-quotes.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E2-09 | 断开 | R2 | 开发中 | PKG-11 | packages/trade-payments/src/payout-and-quotes.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E2-10 | 测试模式 | R2 | 已实现 | PKG-11 | packages/trade-payments/src/payout-and-quotes.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E2-11 | 接口抽象 | R2 | 计划中 | PKG-11 | packages/trade-payments/src/payout-and-quotes.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E2-12 | PayPal | R2 | 计划中 | PKG-11 | packages/trade-payments/src/payout-and-quotes.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E2-13 | 贴付款链接或收款码 | R2 | 计划中 | PKG-11 | packages/trade-payments/src/payout-and-quotes.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E2-14 | 接口级接入的先后 | R2 | 计划中 | PKG-11 | packages/trade-payments/src/payout-and-quotes.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E2-15 | 越南 | R3 | 以后再做 |  |  |  |  |
| E2-16 | 支付编排的底座 | R2 | 计划中 | PKG-11 | packages/trade-payments/src/payout-and-quotes.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |

## E3 收款单与里程碑

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| E3-01 | 付款计划 | R2 | 开发中 | PKG-11 | packages/trade-payments/src/milestones-and-reconcile.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E3-02 | 支付链接 | R2 | 开发中 | PKG-11 | packages/trade-payments/src/milestones-and-reconcile.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E3-03 | 链接属性 | R2 | 开发中 | PKG-11 | packages/trade-payments/src/milestones-and-reconcile.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E3-04 | 买家付款页 | R2 | 开发中 | PKG-11 | packages/trade-payments/src/milestones-and-reconcile.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E3-05 | 额度与风控 | R2 | 开发中 | PKG-11 | packages/trade-payments/src/milestones-and-reconcile.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E3-06 | 状态 | R2 | 开发中 | PKG-11 | packages/trade-payments/src/milestones-and-reconcile.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E3-07 | 回调处理 | R2 | 开发中 | PKG-11 | packages/trade-payments/src/milestones-and-reconcile.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E3-08 | 通知 | R2 | 计划中 | PKG-11 | packages/trade-payments/src/milestones-and-reconcile.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E3-09 | 银行转账核销 | R2 | 开发中 | PKG-11 | packages/trade-payments/src/milestones-and-reconcile.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E3-10 | 订单跟踪 | R2 | 计划中 | PKG-11 | packages/trade-payments/src/milestones-and-reconcile.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E3-11 | 明确不做 | R2 | 以后再做 |  |  |  |  |

## E4 对账、退款与争议

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| E4-01 | 流水 | R2 | 开发中 | PKG-11 | packages/trade-payments/src/milestones-and-reconcile.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E4-02 | 报表 | R2 | 已实现 | PKG-11 | packages/trade-payments/src/milestones-and-reconcile.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E4-03 | 退款 | R2 | 开发中 | PKG-11 | packages/trade-payments/src/milestones-and-reconcile.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E4-04 | 争议与拒付 | R2 | 开发中 | PKG-11 | packages/trade-payments/src/milestones-and-reconcile.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E4-05 | 拒付率监控 | R2 | 开发中 | PKG-11 | packages/trade-payments/src/milestones-and-reconcile.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |
| E4-06 | 税务提示 | R2 | 开发中 | PKG-11 | packages/trade-payments/src/milestones-and-reconcile.ts | packages/trade-payments/tests/trade-payments.test.ts | TR-000072 |

## E5 平台佣金

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| E5-01 | 默认关闭 | R4 | 以后再做 |  |  |  |  |
| E5-02 | 只用原生分账 | R4 | 以后再做 |  |  |  |  |
| E5-03 | 可用性矩阵 | R4 | 以后再做 |  |  |  |  |
| E5-04 | 费率与展示 | R4 | 以后再做 |  |  |  |  |
| E5-05 | 退款与争议 | R4 | 以后再做 |  |  |  |  |

## F1 社媒账号连接

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| F1-01 | 接入方式 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |
| F1-02 | 支持的平台 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |
| F1-03 | 租户映射 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |
| F1-04 | 前置检查 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts<br>packages/growth-ops/src/media-studio-and-ops-panorama.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000095 |
| F1-05 | 健康监控 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts<br>packages/growth-ops/src/media-studio-and-ops-panorama.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000095 |
| F1-06 | 断开 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |
| F1-07 | 接口抽象 | R2 | 已实现 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |
| F1-08 | 聚合商尽调 | R2 | 计划中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |
| F1-09 | 自建直连的路线 | R3 | 以后再做 |  |  |  |  |

## F2 内容计划

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| F2-01 | 输入 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts<br>packages/growth-ops/src/rolling-calendar-state.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000092 |
| F2-02 | 四周日历 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts<br>packages/growth-ops/src/rolling-calendar-state.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000092 |
| F2-03 | 多样性规则 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts<br>packages/growth-ops/src/rolling-calendar-state.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000092 |
| F2-04 | 单条帖子的构成 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts<br>packages/growth-ops/src/rolling-calendar-state.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000092 |
| F2-05 | 按平台改写 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts<br>packages/growth-ops/src/rolling-calendar-state.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000092 |
| F2-06 | 链接策略 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts<br>packages/growth-ops/src/rolling-calendar-state.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000092 |
| F2-07 | 发布时间 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts<br>packages/growth-ops/src/rolling-calendar-state.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000092 |
| F2-08 | 商户设定 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts<br>packages/growth-ops/src/rolling-calendar-state.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000092 |
| F2-09 | 素材缺口 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts<br>packages/growth-ops/src/rolling-calendar-state.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000092 |

## F3 自动发布与闸门

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| F3-01 | 常设授权 | R2 | 开发中 | PKG-01 | packages/guards/src/f3-social-gates.ts | packages/guards/tests/f3-social-gates.test.ts | TR-000059 |
| F3-02 | 闸门一：事实 | R2 | 已实现 | PKG-01 | packages/guards/src/f3-social-gates.ts | packages/guards/tests/f3-social-gates.test.ts | TR-000059 |
| F3-03 | 闸门二：平台规则 | R2 | 已实现 | PKG-01 | packages/guards/src/f3-social-gates.ts | packages/guards/tests/f3-social-gates.test.ts | TR-000059 |
| F3-04 | 闸门三：独特性 | R2 | 开发中 | PKG-01 | packages/guards/src/f3-social-gates.ts | packages/guards/tests/f3-social-gates.test.ts | TR-000059 |
| F3-05 | 闸门四：素材 | R2 | 已实现 | PKG-01 | packages/guards/src/f3-social-gates.ts | packages/guards/tests/f3-social-gates.test.ts | TR-000059 |
| F3-06 | 闸门五：额度与幂等 | R2 | 已实现 | PKG-01 | packages/guards/src/f3-social-gates.ts | packages/guards/tests/f3-social-gates.test.ts | TR-000059 |
| F3-07 | 闸门六：日历 | R2 | 已实现 | PKG-01 | packages/guards/src/f3-social-gates.ts | packages/guards/tests/f3-social-gates.test.ts | TR-000059 |
| F3-08 | 闸门七：授权与状态 | R2 | 已实现 | PKG-01 | packages/guards/src/f3-social-gates.ts | packages/guards/tests/f3-social-gates.test.ts | TR-000059 |
| F3-09 | TikTok 例外 | R2 | 开发中 | PKG-01 | packages/guards/src/f3-social-gates.ts | packages/guards/tests/f3-social-gates.test.ts | TR-000059 |
| F3-10 | 每周预告 | R2 | 开发中 | PKG-01 | packages/guards/src/f3-social-gates.ts<br>packages/growth-ops/src/rolling-calendar-state.ts | packages/guards/tests/f3-social-gates.test.ts | TR-000059、TR-000092 |
| F3-11 | 发布与重试 | R2 | 计划中 | PKG-01 | packages/guards/src/f3-social-gates.ts | packages/guards/tests/f3-social-gates.test.ts | TR-000059 |
| F3-12 | 自动暂停 | R2 | 开发中 | PKG-01 | packages/guards/src/f3-social-gates.ts | packages/guards/tests/f3-social-gates.test.ts | TR-000059 |
| F3-13 | 一键停止 | R2 | 开发中 | PKG-01 | packages/guards/src/f3-social-gates.ts<br>packages/growth-ops/src/rolling-calendar-state.ts | packages/guards/tests/f3-social-gates.test.ts | TR-000059、TR-000092 |
| F3-14 | 事后处理 | R2 | 开发中 | PKG-01 | packages/guards/src/f3-social-gates.ts<br>packages/growth-ops/src/rolling-calendar-state.ts | packages/guards/tests/f3-social-gates.test.ts | TR-000059、TR-000092 |
| F3-15 | 留痕 | R2 | 开发中 | PKG-01 | packages/guards/src/f3-social-gates.ts<br>packages/growth-ops/src/rolling-calendar-state.ts | packages/guards/tests/f3-social-gates.test.ts | TR-000059、TR-000092 |
| F3-16 | 新商户的默认设置 | R2 | 开发中 | PKG-01 | packages/guards/src/f3-social-gates.ts | packages/guards/tests/f3-social-gates.test.ts | TR-000059 |

## F4 媒体制作

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| F4-01 | 图文卡片 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts<br>packages/growth-ops/src/media-studio-and-ops-panorama.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000095 |
| F4-02 | 多比例 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts<br>packages/growth-ops/src/media-studio-and-ops-panorama.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000095 |
| F4-03 | 多图帖 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts<br>packages/growth-ops/src/media-studio-and-ops-panorama.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000095 |
| F4-04 | 短视频 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts<br>packages/growth-ops/src/media-studio-and-ops-panorama.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000095 |
| F4-05 | 音乐 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts<br>packages/growth-ops/src/media-studio-and-ops-panorama.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000095 |
| F4-06 | 规格校验 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |
| F4-07 | 标记 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |
| F4-08 | 配音 | R3 | 以后再做 |  |  |  |  |
| F4-09 | 生成式视频 | R2 | 计划中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |
| F4-10 | 视频供应商可替换 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts<br>packages/growth-ops/src/media-studio-and-ops-panorama.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000095 |

## F5 互动管理

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| F5-01 | 统一收件箱 | R3 | 以后再做 |  |  |  |  |
| F5-02 | 回复建议 | R3 | 以后再做 |  |  |  |  |
| F5-03 | 线索识别 | R3 | 以后再做 |  |  |  |  |
| F5-04 | 过滤 | R3 | 以后再做 |  |  |  |  |
| F5-05 | 自动回复 | R3 | 以后再做 |  |  |  |  |

## F6 内容中心

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| F6-01 | 文章类型 | R3 | 以后再做 |  |  |  |  |
| F6-02 | 依据 | R3 | 以后再做 |  |  |  |  |
| F6-03 | 发布方式 | R3 | 以后再做 |  |  |  |  |
| F6-04 | 独特性 | R3 | 以后再做 |  |  |  |  |
| F6-05 | 全自动的条件 | R3 | 以后再做 |  |  |  |  |
| F6-06 | 复用 | R3 | 以后再做 |  |  |  |  |

## F7 合规的主动开发

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| F7-01 | 名单来源 | R4 | 以后再做 |  |  |  |  |
| F7-02 | 逐国规则 | R4 | 以后再做 |  |  |  |  |
| F7-03 | 发信保护 | R4 | 以后再做 |  |  |  |  |
| F7-04 | 人工确认 | R4 | 以后再做 |  |  |  |  |

## F8 营销活动与落地页

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| F8-01 | 活动 | R3 | 以后再做 |  |  |  |  |
| F8-02 | 素材包 | R3 | 以后再做 |  |  |  |  |
| F8-03 | 效果汇总 | R3 | 以后再做 |  |  |  |  |

## G1 站点统计

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| G1-01 | 事件 | R1 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts<br>packages/growth-ops/src/privacy-funnel-attribution.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000092 |
| G1-02 | 不用 Cookie | R1 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts<br>packages/growth-ops/src/privacy-funnel-attribution.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000092 |
| G1-03 | 地理 | R1 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |
| G1-04 | 过滤 | R1 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |
| G1-05 | 看板 | R1 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts<br>packages/growth-ops/src/privacy-funnel-attribution.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000092 |
| G1-06 | 存储 | R1 | 计划中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |
| G1-07 | 第三方统计 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |
| G1-08 | 实现 | R1 | 计划中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |

## G2 询盘漏斗与归因

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| G2-01 | 漏斗 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts<br>packages/growth-ops/src/privacy-funnel-attribution.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000092 |
| G2-02 | 拆分维度 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts<br>packages/growth-ops/src/privacy-funnel-attribution.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000092 |
| G2-03 | 归因规则 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts<br>packages/growth-ops/src/privacy-funnel-attribution.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000092 |
| G2-04 | 响应时效 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts<br>packages/growth-ops/src/privacy-funnel-attribution.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000092 |
| G2-05 | 流失提示 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts<br>packages/growth-ops/src/media-studio-and-ops-panorama.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000095 |

## G3 社媒效果回流

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| G3-01 | 帖子数据 | R2 | 开发中 | PKG-20 | packages/webhooks-and-channels/src/hub.ts | packages/webhooks-and-channels/tests/webhooks-and-channels.test.ts | TR-000079 |
| G3-02 | 站内转化 | R2 | 开发中 | PKG-20 | packages/webhooks-and-channels/src/hub.ts | packages/webhooks-and-channels/tests/webhooks-and-channels.test.ts | TR-000079 |
| G3-03 | 回写计划 | R2 | 开发中 | PKG-20 | packages/webhooks-and-channels/src/hub.ts<br>packages/growth-ops/src/media-studio-and-ops-panorama.ts | packages/webhooks-and-channels/tests/webhooks-and-channels.test.ts | TR-000079、TR-000095 |
| G3-04 | 平台对比 | R2 | 开发中 | PKG-20 | packages/webhooks-and-channels/src/hub.ts<br>packages/growth-ops/src/media-studio-and-ops-panorama.ts | packages/webhooks-and-channels/tests/webhooks-and-channels.test.ts | TR-000079、TR-000095 |
| G3-05 | 缺口说明 | R2 | 开发中 | PKG-20 | packages/webhooks-and-channels/src/hub.ts<br>packages/growth-ops/src/media-studio-and-ops-panorama.ts | packages/webhooks-and-channels/tests/webhooks-and-channels.test.ts | TR-000079、TR-000095 |

## G4 经营周报

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| G4-01 | 内容 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts<br>packages/growth-ops/src/privacy-funnel-attribution.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000092 |
| G4-02 | 待办 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts<br>packages/growth-ops/src/privacy-funnel-attribution.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000092 |
| G4-03 | 三条建议 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts<br>packages/growth-ops/src/privacy-funnel-attribution.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000092 |
| G4-04 | 发送 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts<br>packages/growth-ops/src/media-studio-and-ops-panorama.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000095 |
| G4-05 | 语言 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/social-and-analytics.ts<br>packages/growth-ops/src/media-studio-and-ops-panorama.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000095 |

## G5 搜索表现

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| G5-01 | 数据接入 | R3 | 以后再做 |  |  |  |  |
| G5-02 | 关联页面 | R3 | 以后再做 |  |  |  |  |
| G5-03 | 提示 | R3 | 以后再做 |  |  |  |  |

## G6 数据导出与接口

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| G6-01 | 批量导出 | R4 | 以后再做 |  |  |  |  |
| G6-02 | 对外接口 | R4 | 以后再做 |  |  |  |  |
| G6-03 | 事件订阅 | R4 | 以后再做 |  |  |  |  |

## H1 模型网关与模型选择

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| H1-01 | 统一协议与网关 | R1 | 开发中 | PKG-02 | packages/ai-gateway/src/gateway.ts | packages/ai-gateway/tests/gateway.test.ts | TR-000060 |
| H1-02 | 端点登记 | R1 | 已实现 | PKG-02 | packages/ai-gateway/src/gateway.ts | packages/ai-gateway/tests/gateway.test.ts | TR-000060 |
| H1-03 | 限制类别 | R1 | 已实现 | PKG-02 | packages/ai-gateway/src/gateway.ts | packages/ai-gateway/tests/gateway.test.ts | TR-000060 |
| H1-04 | 供应商政策表 | R1 | 已实现 | PKG-02 | packages/ai-gateway/src/gateway.ts | packages/ai-gateway/tests/gateway.test.ts | TR-000060 |
| H1-05 | 商户资格 | R1 | 已实现 | PKG-02 | packages/ai-gateway/src/gateway.ts | packages/ai-gateway/tests/gateway.test.ts | TR-000060 |
| H1-06 | 判定看什么 | R1 | 开发中 | PKG-02 | packages/ai-gateway/src/gateway.ts | packages/ai-gateway/tests/gateway.test.ts | TR-000060 |
| H1-07 | 首批 20 家 | R1 | 计划中 | PKG-02 | packages/ai-gateway/src/gateway.ts | packages/ai-gateway/tests/gateway.test.ts | TR-000060 |
| H1-08 | 核验之前用什么 | R1 | 已实现 | PKG-02 | packages/ai-gateway/src/gateway.ts | packages/ai-gateway/tests/gateway.test.ts | TR-000060 |
| H1-09 | 路由函数 | R1 | 已实现 | PKG-02 | packages/ai-gateway/src/gateway.ts | packages/ai-gateway/tests/gateway.test.ts | TR-000060 |
| H1-10 | 硬规则 | R1 | 已实现 | PKG-02 | packages/ai-gateway/src/gateway.ts | packages/ai-gateway/tests/gateway.test.ts | TR-000060 |
| H1-11 | 数据库守卫 | R1 | 计划中 | PKG-02 | packages/ai-gateway/src/gateway.ts | packages/ai-gateway/tests/gateway.test.ts | TR-000060 |
| H1-12 | 商户选模型 | R1 | 开发中 | PKG-02 | packages/ai-gateway/src/gateway.ts<br>packages/ai-gateway/src/streaming-batch-and-onboarding.ts | packages/ai-gateway/tests/gateway.test.ts | TR-000060、TR-000096 |
| H1-13 | 检查类任务的模型 | R1 | 已实现 | PKG-02 | packages/ai-gateway/src/gateway.ts | packages/ai-gateway/tests/gateway.test.ts | TR-000060 |
| H1-14 | 脱敏 | R1 | 开发中 | PKG-02 | packages/ai-gateway/src/gateway.ts | packages/ai-gateway/tests/gateway.test.ts | TR-000060 |
| H1-15 | 保护性上限 | R1 | 已实现 | PKG-02 | packages/ai-gateway/src/gateway.ts | packages/ai-gateway/tests/gateway.test.ts | TR-000060 |
| H1-16 | 计量 | R1 | 开发中 | PKG-02 | packages/ai-gateway/src/gateway.ts<br>packages/db-repositories/src/extended-sql-repos.ts | packages/ai-gateway/tests/gateway.test.ts | TR-000060、TR-000098 |
| H1-17 | 可靠性 | R1 | 开发中 | PKG-02 | packages/ai-gateway/src/gateway.ts<br>packages/ai-gateway/src/streaming-batch-and-onboarding.ts | packages/ai-gateway/tests/gateway.test.ts | TR-000060、TR-000096 |
| H1-18 | 结构化输出 | R1 | 已实现 | PKG-02 | packages/ai-gateway/src/gateway.ts | packages/ai-gateway/tests/gateway.test.ts | TR-000060 |
| H1-19 | 降本手段 | R1 | 开发中 | PKG-02 | packages/ai-gateway/src/gateway.ts<br>packages/ai-gateway/src/streaming-batch-and-onboarding.ts | packages/ai-gateway/tests/gateway.test.ts | TR-000060、TR-000096 |
| H1-20 | 研发与生产分开 | R1 | 已实现 | PKG-02 | packages/ai-gateway/src/gateway.ts | packages/ai-gateway/tests/gateway.test.ts | TR-000060 |
| H1-21 | 供应商条款台账 | R1 | 已实现 | PKG-02 | packages/ai-gateway/src/gateway.ts | packages/ai-gateway/tests/gateway.test.ts | TR-000060 |
| H1-22 | 境内处理同意书 | R1 | 开发中 | PKG-02 | packages/ai-gateway/src/gateway.ts<br>packages/ai-gateway/src/streaming-batch-and-onboarding.ts | packages/ai-gateway/tests/gateway.test.ts | TR-000060、TR-000096 |
| H1-23 | 第二道防线：密钥白名单 | R1 | 已实现 | PKG-02 | packages/ai-gateway/src/gateway.ts | packages/ai-gateway/tests/gateway.test.ts | TR-000060 |
| H1-24 | 接入所有模型 | R1 | 开发中 | PKG-02 | packages/ai-gateway/src/gateway.ts<br>packages/ai-gateway/src/streaming-batch-and-onboarding.ts | packages/ai-gateway/tests/gateway.test.ts | TR-000060、TR-000096 |
| H1-25 | 网关的安全 | R1 | 开发中 | PKG-02 | packages/ai-gateway/src/gateway.ts | packages/ai-gateway/tests/gateway.test.ts | TR-000060 |
| H1-26 | 面向买家的客服 | R2 | 已实现 | PKG-02 | packages/ai-gateway/src/gateway.ts | packages/ai-gateway/tests/gateway.test.ts | TR-000060 |

## H2 工作流

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| H2-01 | 工作流清单 | R1 | 开发中 | PKG-02 | packages/workflows/src/engine.ts<br>packages/workflows/src/standard-workflows-and-autonomy.ts | packages/workflows/tests/workflows.test.ts | TR-000061、TR-000092 |
| H2-02 | R2 新增 | R2 | 开发中 | PKG-02 | packages/workflows/src/engine.ts<br>packages/workflows/src/standard-workflows-and-autonomy.ts | packages/workflows/tests/workflows.test.ts | TR-000061、TR-000092 |
| H2-03 | 步骤幂等 | R1 | 开发中 | PKG-02 | packages/workflows/src/engine.ts | packages/workflows/tests/workflows.test.ts | TR-000061 |
| H2-04 | 负载只带编号 | R1 | 已实现 | PKG-02 | packages/workflows/src/engine.ts | packages/workflows/tests/workflows.test.ts | TR-000061 |
| H2-05 | 状态镜像 | R1 | 开发中 | PKG-02 | packages/workflows/src/engine.ts<br>packages/db-repositories/src/extended-sql-repos.ts | packages/workflows/tests/workflows.test.ts | TR-000061、TR-000098 |
| H2-06 | 人工等待点 | R1 | 开发中 | PKG-02 | packages/workflows/src/engine.ts<br>packages/db-repositories/src/extended-sql-repos.ts | packages/workflows/tests/workflows.test.ts | TR-000061、TR-000098 |
| H2-07 | 补偿 | R1 | 开发中 | PKG-02 | packages/workflows/src/engine.ts | packages/workflows/tests/workflows.test.ts | TR-000061 |
| H2-08 | 公平调度 | R1 | 开发中 | PKG-02 | packages/workflows/src/engine.ts | packages/workflows/tests/workflows.test.ts | TR-000061 |
| H2-09 | 成本与耗时 | R1 | 开发中 | PKG-02 | packages/workflows/src/engine.ts | packages/workflows/tests/workflows.test.ts | TR-000061 |
| H2-10 | 引擎可替换 | R1 | 开发中 | PKG-02 | packages/workflows/src/engine.ts | packages/workflows/tests/workflows.test.ts | TR-000061 |

## H3 提示词与评估

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| H3-01 | 提示词登记 | R1 | 开发中 | PKG-06 | packages/ai-gateway/src/prompts-eval.ts | packages/ai-gateway/tests/h3-prompts-eval.test.ts | TR-000066 |
| H3-02 | 按模型分别调 | R1 | 开发中 | PKG-06 | packages/ai-gateway/src/prompts-eval.ts | packages/ai-gateway/tests/h3-prompts-eval.test.ts | TR-000066 |
| H3-03 | 评估集 | R1 | 开发中 | PKG-06 | packages/ai-gateway/src/prompts-eval.ts | packages/ai-gateway/tests/h3-prompts-eval.test.ts | TR-000066 |
| H3-04 | 在生产模型上跑 | R1 | 开发中 | PKG-06 | packages/ai-gateway/src/prompts-eval.ts | packages/ai-gateway/tests/h3-prompts-eval.test.ts | TR-000066 |
| H3-05 | 线上质量信号 | R1 | 开发中 | PKG-06 | packages/ai-gateway/src/prompts-eval.ts | packages/ai-gateway/tests/h3-prompts-eval.test.ts | TR-000066 |
| H3-06 | 攻击用例集 | R1 | 已实现 | PKG-06 | packages/ai-gateway/src/prompts-eval.ts | packages/ai-gateway/tests/h3-prompts-eval.test.ts | TR-000066 |
| H3-07 | 灰度 | R2 | 开发中 | PKG-06 | packages/ai-gateway/src/prompts-eval.ts | packages/ai-gateway/tests/h3-prompts-eval.test.ts | TR-000066 |
| H3-08 | 实现 | R1 | 开发中 | PKG-06 | packages/ai-gateway/src/prompts-eval.ts | packages/ai-gateway/tests/h3-prompts-eval.test.ts | TR-000066 |

## H4 检索与知识

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| H4-01 | 先查事实 | R1 | 已实现 | PKG-06 | packages/ai-gateway/src/retrieval.ts | packages/ai-gateway/tests/h4-retrieval.test.ts | TR-000066 |
| H4-02 | 文档检索 | R1 | 开发中 | PKG-06 | packages/ai-gateway/src/retrieval.ts | packages/ai-gateway/tests/h4-retrieval.test.ts | TR-000066 |
| H4-03 | 租户隔离 | R1 | 开发中 | PKG-06 | packages/ai-gateway/src/retrieval.ts | packages/ai-gateway/tests/h4-retrieval.test.ts | TR-000066 |
| H4-04 | 平台知识库 | R1 | 开发中 | PKG-06 | packages/ai-gateway/src/retrieval.ts | packages/ai-gateway/tests/h4-retrieval.test.ts | TR-000066 |
| H4-05 | 更新 | R1 | 开发中 | PKG-06 | packages/ai-gateway/src/retrieval.ts | packages/ai-gateway/tests/h4-retrieval.test.ts | TR-000066 |
| H4-06 | 可追溯 | R1 | 开发中 | PKG-06 | packages/ai-gateway/src/retrieval.ts | packages/ai-gateway/tests/h4-retrieval.test.ts | TR-000066 |

## H5 安全护栏

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| H5-01 | 不可信内容隔离 | R1 | 已实现 | PKG-01 | packages/guards/src/h5-guardrails.ts | packages/guards/tests/h5-guardrails.test.ts | TR-000059 |
| H5-02 | 注入检测 | R1 | 开发中 | PKG-01 | packages/guards/src/h5-guardrails.ts | packages/guards/tests/h5-guardrails.test.ts | TR-000059 |
| H5-03 | 模型没有工具 | R1 | 已实现 | PKG-01 | packages/guards/src/h5-guardrails.ts | packages/guards/tests/h5-guardrails.test.ts | TR-000059 |
| H5-04 | 输出检查 | R1 | 已实现 | PKG-01 | packages/guards/src/h5-guardrails.ts | packages/guards/tests/h5-guardrails.test.ts | TR-000059 |
| H5-05 | 行业规则 | R1 | 已实现 | PKG-01 | packages/guards/src/h5-guardrails.ts | packages/guards/tests/h5-guardrails.test.ts | TR-000059 |
| H5-06 | 买家侧隔离 | R1 | 已实现 | PKG-01 | packages/guards/src/h5-guardrails.ts | packages/guards/tests/h5-guardrails.test.ts | TR-000059 |
| H5-07 | 输入限制 | R1 | 已实现 | PKG-01 | packages/guards/src/h5-guardrails.ts | packages/guards/tests/h5-guardrails.test.ts | TR-000059 |

## H6 自主度与常设授权

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| H6-01 | 四个等级 | R1 | 已实现 | PKG-02 | packages/workflows/src/autopilot.ts | packages/workflows/tests/autopilot-guard.test.ts | TR-000061 |
| H6-02 | 各动作的等级 | R1 | 已实现 | PKG-02 | packages/workflows/src/autopilot.ts | packages/workflows/tests/autopilot-guard.test.ts | TR-000061 |
| H6-03 | 授权记录 | R2 | 开发中 | PKG-02 | packages/workflows/src/autopilot.ts | packages/workflows/tests/autopilot-guard.test.ts | TR-000061 |
| H6-04 | 停止开关 | R1 | 开发中 | PKG-02 | packages/workflows/src/autopilot.ts<br>packages/workflows/src/standard-workflows-and-autonomy.ts | packages/workflows/tests/autopilot-guard.test.ts | TR-000061、TR-000092 |
| H6-05 | 升级路径 | R2 | 开发中 | PKG-02 | packages/workflows/src/autopilot.ts<br>packages/workflows/src/standard-workflows-and-autonomy.ts | packages/workflows/tests/autopilot-guard.test.ts | TR-000061、TR-000092 |

## H7 经营助手（对话入口）

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| H7-01 | 入口 | R2 | 计划中 | PKG-13 | packages/orchestration/src/merchant-assistant.ts | packages/orchestration/tests/orchestration.test.ts | TR-000074 |
| H7-02 | 能办的事 | R2 | 开发中 | PKG-13 | packages/orchestration/src/merchant-assistant.ts | packages/orchestration/tests/orchestration.test.ts | TR-000074 |
| H7-03 | 意图路由 | R2 | 开发中 | PKG-13 | packages/orchestration/src/merchant-assistant.ts | packages/orchestration/tests/orchestration.test.ts | TR-000074 |
| H7-04 | 权限不变 | R2 | 已实现 | PKG-13 | packages/orchestration/src/merchant-assistant.ts | packages/orchestration/tests/orchestration.test.ts | TR-000074 |
| H7-05 | 自主度不变 | R2 | 开发中 | PKG-13 | packages/orchestration/src/merchant-assistant.ts | packages/orchestration/tests/orchestration.test.ts | TR-000074 |
| H7-06 | 上下文 | R2 | 开发中 | PKG-13 | packages/orchestration/src/merchant-assistant.ts | packages/orchestration/tests/orchestration.test.ts | TR-000074 |
| H7-07 | 模型 | R2 | 开发中 | PKG-13 | packages/orchestration/src/merchant-assistant.ts | packages/orchestration/tests/orchestration.test.ts | TR-000074 |
| H7-08 | 记录 | R2 | 开发中 | PKG-13 | packages/orchestration/src/merchant-assistant.ts | packages/orchestration/tests/orchestration.test.ts | TR-000074 |

## I1 平台运营台

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| I1-01 | 租户总览 | R1 | 开发中 | PKG-15 | packages/api-server/src/builtin-procedures.ts<br>packages/growth-ops/src/media-studio-and-ops-panorama.ts | packages/api-server/tests/api-server.test.ts | TR-000077、TR-000095 |
| I1-02 | 五个队列 | R1 | 开发中 | PKG-15 | packages/api-server/src/builtin-procedures.ts<br>packages/growth-ops/src/media-studio-and-ops-panorama.ts | packages/api-server/tests/api-server.test.ts | TR-000077、TR-000095 |
| I1-03 | 处置动作 | R1 | 开发中 | PKG-15 | packages/api-server/src/builtin-procedures.ts | packages/api-server/tests/api-server.test.ts | TR-000077 |
| I1-04 | 功能开关 | R1 | 开发中 | PKG-15 | packages/api-server/src/builtin-procedures.ts<br>packages/growth-ops/src/media-studio-and-ops-panorama.ts | packages/api-server/tests/api-server.test.ts | TR-000077、TR-000095 |
| I1-05 | 模型管理 | R1 | 开发中 | PKG-15 | packages/api-server/src/builtin-procedures.ts<br>packages/growth-ops/src/media-studio-and-ops-panorama.ts | packages/api-server/tests/api-server.test.ts | TR-000077、TR-000095 |
| I1-06 | 行业包发布 | R1 | 开发中 | PKG-15 | packages/api-server/src/builtin-procedures.ts | packages/api-server/tests/api-server.test.ts | TR-000077 |
| I1-07 | 公告 | R2 | 开发中 | PKG-15 | packages/api-server/src/builtin-procedures.ts<br>packages/growth-ops/src/media-studio-and-ops-panorama.ts | packages/api-server/tests/api-server.test.ts | TR-000077、TR-000095 |
| I1-08 | 员工权限 | R1 | 开发中 | PKG-15 | packages/api-server/src/builtin-procedures.ts | packages/api-server/tests/api-server.test.ts | TR-000077 |
| I1-09 | 默认看不到商户数据 | R1 | 开发中 | PKG-15 | packages/api-server/src/builtin-procedures.ts | packages/api-server/tests/api-server.test.ts | TR-000077 |

## I2 信任与安全

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| I2-01 | 可接受使用政策 | R1 | 已实现 | PKG-12 | packages/growth-ops/src/ops-and-slo.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |
| I2-02 | 发布前检测 | R1 | 开发中 | PKG-12 | packages/growth-ops/src/ops-and-slo.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |
| I2-03 | 举报处理 | R1 | 开发中 | PKG-12 | packages/growth-ops/src/ops-and-slo.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |
| I2-04 | 侵权通知 | R1 | 开发中 | PKG-12 | packages/growth-ops/src/ops-and-slo.ts<br>packages/growth-ops/src/media-studio-and-ops-panorama.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000095 |
| I2-05 | 制裁与出口管制 | R1 | 开发中 | PKG-12 | packages/growth-ops/src/ops-and-slo.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |
| I2-06 | 申诉 | R1 | 开发中 | PKG-12 | packages/growth-ops/src/ops-and-slo.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |
| I2-07 | 滥用指标 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/ops-and-slo.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |
| I2-08 | 官方请求 | R1 | 开发中 | PKG-12 | packages/growth-ops/src/ops-and-slo.ts<br>packages/growth-ops/src/media-studio-and-ops-panorama.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000095 |

## I3 审计日志

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| I3-01 | 覆盖范围 | R1 | 已实现 | PKG-12 | packages/growth-ops/src/audit-ledger.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |
| I3-02 | 字段 | R1 | 已实现 | PKG-12 | packages/growth-ops/src/audit-ledger.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |
| I3-03 | 只增不改 | R1 | 开发中 | PKG-12 | packages/growth-ops/src/audit-ledger.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |
| I3-04 | 保留 | R1 | 开发中 | PKG-12 | packages/growth-ops/src/audit-ledger.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |
| I3-05 | 商户可见 | R1 | 开发中 | PKG-12 | packages/growth-ops/src/audit-ledger.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |
| I3-06 | 不记正文 | R1 | 已实现 | PKG-12 | packages/growth-ops/src/audit-ledger.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |

## I4 计量与成本

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| I4-01 | 成本归集 | R1 | 开发中 | PKG-05 | packages/adapters/src/wallet-ledger.ts<br>packages/growth-ops/src/privacy-funnel-attribution.ts<br>packages/db-repositories/src/extended-sql-repos.ts | packages/adapters/tests/wallet-ledger.test.ts | TR-000065、TR-000092、TR-000098 |
| I4-02 | 收入与毛利 | R1 | 开发中 | PKG-05 | packages/adapters/src/wallet-ledger.ts<br>packages/growth-ops/src/privacy-funnel-attribution.ts | packages/adapters/tests/wallet-ledger.test.ts | TR-000065、TR-000092 |
| I4-03 | 计量对账 | R1 | 开发中 | PKG-05 | packages/adapters/src/wallet-ledger.ts | packages/adapters/tests/wallet-ledger.test.ts | TR-000065 |
| I4-04 | 异常告警 | R1 | 开发中 | PKG-05 | packages/adapters/src/wallet-ledger.ts | packages/adapters/tests/wallet-ledger.test.ts | TR-000065 |
| I4-05 | 滥用识别 | R1 | 开发中 | PKG-05 | packages/adapters/src/wallet-ledger.ts | packages/adapters/tests/wallet-ledger.test.ts | TR-000065 |
| I4-06 | 平台承担的调用 | R1 | 计划中 | PKG-05 | packages/adapters/src/wallet-ledger.ts | packages/adapters/tests/wallet-ledger.test.ts | TR-000065 |
| I4-07 | 校准 | R1 | 计划中 | PKG-05 | packages/adapters/src/wallet-ledger.ts | packages/adapters/tests/wallet-ledger.test.ts | TR-000065 |
| I4-08 | 第三方按次费用 | R1 | 开发中 | PKG-05 | packages/adapters/src/wallet-ledger.ts | packages/adapters/tests/wallet-ledger.test.ts | TR-000065 |

## I5 合规运营

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| I5-01 | 角色界定 | R1 | 计划中 | PKG-12 | packages/growth-ops/src/ops-and-slo.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |
| I5-02 | 数据地图 | R1 | 开发中 | PKG-12 | packages/growth-ops/src/ops-and-slo.ts<br>packages/growth-ops/src/media-studio-and-ops-panorama.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000095 |
| I5-03 | 子处理方 | R1 | 开发中 | PKG-12 | packages/growth-ops/src/ops-and-slo.ts<br>packages/growth-ops/src/media-studio-and-ops-panorama.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000095 |
| I5-04 | 数据主体请求 | R1 | 开发中 | PKG-12 | packages/growth-ops/src/ops-and-slo.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |
| I5-05 | 泄露响应 | R1 | 开发中 | PKG-12 | packages/growth-ops/src/ops-and-slo.ts<br>packages/growth-ops/src/media-studio-and-ops-panorama.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000095 |
| I5-06 | 数据保护官 | R2 | 开发中 | PKG-12 | packages/growth-ops/src/ops-and-slo.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |
| I5-07 | 跨境传输 | R1 | 计划中 | PKG-12 | packages/growth-ops/src/ops-and-slo.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |
| I5-08 | 保留与删除 | R1 | 开发中 | PKG-12 | packages/growth-ops/src/ops-and-slo.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |
| I5-09 | 条款体系 | R1 | 开发中 | PKG-12 | packages/growth-ops/src/ops-and-slo.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |
| I5-10 | 税务配置 | R1 | 开发中 | PKG-12 | packages/growth-ops/src/ops-and-slo.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |
| I5-11 | 安全认证 | R4 | 以后再做 |  |  |  |  |
| I5-12 | 中国大陆 | R1 | 计划中 | PKG-12 | packages/growth-ops/src/ops-and-slo.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |
| I5-13 | 两家公司之间 | R1 | 计划中 | PKG-12 | packages/growth-ops/src/ops-and-slo.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |
| I5-14 | AI 透明度 | R2 | 已实现 | PKG-12 | packages/growth-ops/src/ops-and-slo.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070 |
| I5-15 | 境内处理同意书 | R1 | 开发中 | PKG-12 | packages/growth-ops/src/ops-and-slo.ts<br>packages/ai-gateway/src/streaming-batch-and-onboarding.ts | packages/growth-ops/tests/growth-ops.test.ts | TR-000070、TR-000096 |

## I6 可观测性、备份与安全工程

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| I6-01 | 日志与追踪 | R1 | 开发中 | PKG-19 | packages/scheduler/src/jobs.ts | packages/scheduler/tests/scheduler.test.ts | TR-000080 |
| I6-02 | 服务目标 | R1 | 已实现 | PKG-19 | packages/scheduler/src/jobs.ts | packages/scheduler/tests/scheduler.test.ts | TR-000080 |
| I6-03 | 告警分级 | R1 | 开发中 | PKG-19 | packages/scheduler/src/jobs.ts<br>packages/growth-ops/src/privacy-funnel-attribution.ts | packages/scheduler/tests/scheduler.test.ts | TR-000080、TR-000092 |
| I6-04 | 备份与恢复 | R1 | 开发中 | PKG-19 | packages/scheduler/src/jobs.ts | packages/scheduler/tests/scheduler.test.ts | TR-000080 |
| I6-05 | 密钥与加密 | R1 | 已实现 | PKG-19 | packages/scheduler/src/jobs.ts | packages/scheduler/tests/scheduler.test.ts | TR-000080 |
| I6-06 | 应用安全基线 | R1 | 已实现 | PKG-19 | packages/scheduler/src/jobs.ts | packages/scheduler/tests/scheduler.test.ts | TR-000080 |
| I6-07 | 供应链 | R1 | 开发中 | PKG-19 | packages/scheduler/src/jobs.ts | packages/scheduler/tests/scheduler.test.ts | TR-000080 |
| I6-08 | 隔离测试 | R1 | 已实现 | PKG-19 | packages/scheduler/src/jobs.ts | packages/scheduler/tests/scheduler.test.ts | TR-000080 |
| I6-09 | 渗透测试 | R2 | 计划中 | PKG-19 | packages/scheduler/src/jobs.ts | packages/scheduler/tests/scheduler.test.ts | TR-000080 |
| I6-10 | 漏洞披露 | R1 | 已实现 | PKG-19 | packages/scheduler/src/jobs.ts<br>packages/growth-ops/src/media-studio-and-ops-panorama.ts | packages/scheduler/tests/scheduler.test.ts | TR-000080、TR-000095 |
| I6-11 | 事件响应手册 | R1 | 已实现 | PKG-19 | packages/scheduler/src/jobs.ts<br>docs/engineering/runbooks/README.md | packages/scheduler/tests/scheduler.test.ts | TR-000080、TR-000095 |

## I7 平台官网与获客

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| I7-01 | 页面 | R1 | 已实现 | PKG-23 | packages/marketing-funnel/src/index.ts | packages/marketing-funnel/tests/marketing-funnel.test.ts | TR-000083 |
| I7-02 | 语言 | R1 | 已实现 | PKG-23 | packages/marketing-funnel/src/index.ts | packages/marketing-funnel/tests/marketing-funnel.test.ts | TR-000083 |
| I7-03 | 自用 | R1 | 已实现 | PKG-23 | packages/marketing-funnel/src/index.ts | packages/marketing-funnel/tests/marketing-funnel.test.ts | TR-000083 |
| I7-04 | 注册漏斗 | R1 | 开发中 | PKG-23 | packages/marketing-funnel/src/index.ts | packages/marketing-funnel/tests/marketing-funnel.test.ts | TR-000083 |
| I7-05 | 推荐与渠道 | R3 | 以后再做 |  |  |  |  |

## I8 代理商与开放连接

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| I8-01 | 代理商工作台 | R4 | 以后再做 |  |  |  |  |
| I8-02 | 白标 | R4 | 以后再做 |  |  |  |  |
| I8-03 | 连接器 | R4 | 以后再做 |  |  |  |  |
| I8-04 | 权限 | R4 | 以后再做 |  |  |  |  |

## J2 多模型协作规程

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| J2-01 | 唯一规格来源 | R1 | 已验证 | M-J2 | docs/engineering/MULTI-MODEL-COLLAB.md<br>tools/eng/collab.mjs | tools/eng/tests/m-j2-collab.test.mjs | TR-000053 |
| J2-02 | 任务卡 | R1 | 已验证 | M-J2 | docs/engineering/MULTI-MODEL-COLLAB.md<br>tools/eng/collab.mjs | tools/eng/tests/m-j2-collab.test.mjs | TR-000053 |
| J2-03 | 先写验收测试 | R1 | 已验证 | M-J2 | docs/engineering/MULTI-MODEL-COLLAB.md<br>tools/eng/collab.mjs | tools/eng/tests/m-j2-collab.test.mjs | TR-000053 |
| J2-04 | 交叉评审 | R1 | 已验证 | M-J2 | docs/engineering/MULTI-MODEL-COLLAB.md<br>tools/eng/collab.mjs | tools/eng/tests/m-j2-collab.test.mjs | TR-000053 |
| J2-05 | 分歧处理 | R1 | 已验证 | M-J2 | docs/engineering/MULTI-MODEL-COLLAB.md<br>tools/eng/collab.mjs | tools/eng/tests/m-j2-collab.test.mjs | TR-000053 |
| J2-06 | 上下文包 | R1 | 已验证 | M-J2 | docs/engineering/MULTI-MODEL-COLLAB.md<br>tools/eng/collab.mjs | tools/eng/tests/m-j2-collab.test.mjs | TR-000053 |
| J2-07 | 合并门禁 | R1 | 已验证 | M-J2 | docs/engineering/MULTI-MODEL-COLLAB.md<br>tools/eng/collab.mjs | tools/eng/tests/m-j2-collab.test.mjs | TR-000053 |
| J2-08 | 不给真实数据 | R1 | 已验证 | M-J2 | docs/engineering/MULTI-MODEL-COLLAB.md<br>tools/eng/collab.mjs | tools/eng/tests/m-j2-collab.test.mjs | TR-000053 |
| J2-09 | 方案汇总 | R1 | 已验证 | M-J2 | docs/engineering/MULTI-MODEL-COLLAB.md<br>tools/eng/collab.mjs | tools/eng/tests/m-j2-collab.test.mjs | TR-000053 |

## J5 开源组件的选用与治理

| 功能点 | 标题 | 期 | 状态 | 任务 | 代码 | 测试 | 证据 |
|---|---|---|---|---|---|---|---|
| J5-01 | 组件清单 | R1 | 已实现 | PKG-17 | packages/oss-governance/src/index.ts | packages/oss-governance/tests/oss-governance.test.ts | TR-000075 |
| J5-02 | 许可闸门 | R1 | 已实现 | PKG-17 | packages/oss-governance/src/index.ts | packages/oss-governance/tests/oss-governance.test.ts | TR-000075 |
| J5-03 | AGPL 与 GPL 的用法 | R1 | 已实现 | PKG-17 | packages/oss-governance/src/index.ts | packages/oss-governance/tests/oss-governance.test.ts | TR-000075 |
| J5-04 | 企业版目录 | R1 | 已实现 | PKG-17 | packages/oss-governance/src/index.ts | packages/oss-governance/tests/oss-governance.test.ts | TR-000075 |
| J5-05 | 版本锁定与延迟升级 | R1 | 已实现 | PKG-17 | packages/oss-governance/src/index.ts | packages/oss-governance/tests/oss-governance.test.ts | TR-000075 |
| J5-06 | 出网白名单 | R1 | 开发中 | PKG-17 | packages/oss-governance/src/index.ts | packages/oss-governance/tests/oss-governance.test.ts | TR-000075 |
| J5-07 | 密钥隔离 | R1 | 已实现 | PKG-17 | packages/oss-governance/src/index.ts | packages/oss-governance/tests/oss-governance.test.ts | TR-000075 |
| J5-08 | 租户映射与开户编排 | R1 | 已实现 | PKG-17 | packages/oss-governance/src/index.ts<br>packages/perf-and-chaos/src/index.ts | packages/oss-governance/tests/oss-governance.test.ts | TR-000075、TR-000090 |
| J5-09 | 数据联动 | R1 | 开发中 | PKG-17 | packages/oss-governance/src/index.ts<br>packages/perf-and-chaos/src/index.ts | packages/oss-governance/tests/oss-governance.test.ts | TR-000075、TR-000090 |
| J5-10 | 备份与恢复 | R1 | 已实现 | PKG-17 | packages/oss-governance/src/index.ts | packages/oss-governance/tests/oss-governance.test.ts | TR-000075 |
| J5-11 | 接入方式 | R1 | 已实现 | PKG-17 | packages/oss-governance/src/index.ts | packages/oss-governance/tests/oss-governance.test.ts | TR-000075 |
| J5-12 | 二次开发的界线 | R1 | 已实现 | PKG-17 | packages/oss-governance/src/index.ts | packages/oss-governance/tests/oss-governance.test.ts | TR-000075 |
| J5-13 | 定期复查 | R1 | 已实现 | PKG-17 | packages/oss-governance/src/index.ts<br>packages/growth-ops/src/media-studio-and-ops-panorama.ts | packages/oss-governance/tests/oss-governance.test.ts | TR-000075、TR-000095 |
| J5-14 | 分期引入 | R1 | 已实现 | PKG-17 | packages/oss-governance/src/index.ts | packages/oss-governance/tests/oss-governance.test.ts | TR-000075、TR-000151 |
| J5-15 | 高星优先的查找步骤 | R1 | 开发中 | PKG-17 | packages/oss-governance/src/index.ts | packages/oss-governance/tests/oss-governance.test.ts | TR-000075 |
