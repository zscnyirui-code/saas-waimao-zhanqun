# 交叉评审报告：FRZ-04 数据模型统稿 72 份迁移、会话身份与 RLS 收口

- 任务编号：`FRZ-04`
- 实现作者（actor）：`claude`
- 评审作者（actor）：`gemini`
- 评审结论：`APPROVED`（无高、中级发现；4 条低级建议，不阻塞）

评审范围：提交 `499b7af` 的 `packages/db/migrations/0007_core_mirror.sql`、`0945`、`0946`、`0950`、`0955`、`0960`、`0965`、`0970` 与 `packages/db/src/{client,connect,driver,entries}.ts`；`0100..0940` 的按段修正只抽查了 diff 统计与锁定测试覆盖，未逐文件通读（如实声明）。

## 1. 租户隔离

- `client.ts` 四种会话身份分流清楚：`asTenant`（第 198 行起）要求 `actor` 为 MEMBER/SYSTEM/BUYER，MEMBER 额外校验 `membership` 为 ACTIVE（第 171-177 行），SYSTEM/BUYER 只能经 `worker`/`all` 入口（第 188-193 行）且不接受 `userId`；`asPublic` 只落 `app_public`；嵌套事务被 `AsyncLocalStorage` 拒绝（第 134-138 行）。
- `0955` 把 `app_auth` 的查找策略从整表可见收紧为只放出事务级 `app.lookup_*` 对应的单行（第 15-36 行），没有放行任何租户业务表。
- `0960` 的 `kyb_read_gate` 是 `RESTRICTIVE` 策略（第 168-172 行），平台读取 KYB 材料必须挂一条生效的 `KYB_DOCUMENT_VIEW` 员工操作且租户一致。
- 实测：`pnpm --filter @platform/db run test`（PGlite，含 152 张租户表逐表探测）17 个文件 499 通过、6 跳过；跳过项是只能在真实 PostgreSQL 上跑的用例，本次未重跑（任务证据 TR-000136/137 记录了真库结果）。

## 2. 权限矩阵

- `entries.ts` 把五类登录入口与可用角色固定成一份常量，`connect.ts` 与 `client.ts` 共用；`edge` 只有 `app_public`，`admin` 没有 `app_platform`，与第 5 节的入口隔离一致。
- `asPlatform` 强制理由 4–500 字（`client.ts` 第 218-219 行），库里 `staff_action_reason_length` 同口径（`0970` 第 141-143 行）。
- `asSystem` 固定 `SYSTEM_STAFF_ID` 且要求 workflowKey/runId 格式合法（第 233-240 行）；`app_is_system_staff()` 同时要求 `app_platform`、系统账号、非 `app_login_ops` 会话（`0960` 第 21-26 行）；系统账号不能建会话、不能做第二人复核、不能注销（`0960` 第 29-39、131-156 行）。
- 低（读代码推断）：`TenantCtx.actor` 在类型上仍是可选（`client.ts` 第 26 行，注释自己写明“运行时必填”），漏写 actor 要到运行时才报错，编译期拦不住。建议后续在不破坏既有签名的前提下用重载收紧。

## 3. 幂等性

- 迁移器 SHA-256 与递增顺序校验由既有 `migrations.test.ts` 覆盖，本次全部通过（含“已应用的迁移被改动/改名/删除时拒绝”）。
- 触发器侧：发件箱充值入账事件先查 `payload ->> 'topup_id'` 是否已有同类事件再插入（`0970` 第 47-58 行），重放不会重复发事件；`0965` 的 `autopilot_grant` 重叠守卫改为区间互斥（第 16-30 行）。
- 未发现需要幂等键而缺失的外部副作用写入。

## 4. 错误处理

- 迁移与触发器统一使用确定的 SQLSTATE：越权 `42501`、规则违反 `23514`、外键语义 `23503`、重复 `23505`（例如 `0960` 第 33、134、150 行，`0965` 第 24、84、116 行），失败关闭。
- `driver.ts` 的提交结果分类（`CommitOutcomeUnknownError`、`ConnectionStateError`、`TransactionAbortedError`）未被本次改动削弱，`APP_KEYS` 新增到 13 个（`driver.ts` 第 314-328 行）并在连接归还时统一清空（第 720 行），覆盖 `app.lookup_*`、`app.request_id`、`app.staff_action_id` 等本次新增键。
- 低（读代码推断）：`db-repositories`、`launch-readiness`、`local-server` 的测试脚本只跑 `PLATFORM_DB_ONLY_RANGE=0001-0006`（各自 package.json），也就是桥接仓储与本机全栈测试没有在 `0945..0970` 之后的完整库上跑过；完整库的覆盖靠 `packages/db` 自己的测试。建议后续补一条完整迁移范围的集成用例。

## 5. 敏感数据

- 认证查找只接受规范化后的邮箱、E.164 手机号、64 位十六进制令牌哈希与受限字符集的 IdP 主体（`client.ts` 第 82-101 行），明文令牌不进查找键；`session`/`invite_code`/`member_invite` 都按哈希匹配（`0955` 第 22-36 行）。
- `0960` 的账号注销采用原地匿名化并禁止清除 `erased_at`（第 117-143 行）；`0955`/`0960` 的保留期通道 `app_retention` 为 `NOLOGIN`、策略带法定下限（审计 24 个月、已投递发件箱 90 天）。
- 低（读代码推断）：`audit_log`、`event_outbox`、`analytics_event` 的 `app_retention` 删除策略已建，但只有 `login_event` 配了 `SECURITY DEFINER` 清理函数（`0955` 第 64-80 行）；其余三表的到期清理由谁、以什么身份执行，迁移里没有写明，需要在 `scheduler` 实现时落到文档或函数里。

## 6. 规格逐条对照

- 对照 `docs/spec/rulings.md` 的 R-035/R-036/R-037/R-044/R-047/R-048/R-053/R-054/R-055/R-056/R-057/R-058/R-083/R-084/R-120/R-132/R-135/R-142，迁移与客户端都有对应实现和锁定测试（`frz04-session-identity`、`frz04-tenant-isolation`、`frz04-schema-contract` 等）。
- 21 个锁定测试文件的 SHA-256 与 `.eng/test-locks/locks-frz04-tests.json` 一致（`verify-tests` 通过，`checked: 21`），未发现测试被弱化。
- 低（读代码推断）：`0970` 的事件目录 `app_event_types()` 是硬编码数组（第 6-8 行），与 `packages/core` 的 `EVENTS` 靠测试保持一致；新增事件时要同时改两处。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低 | `packages/db/src/client.ts:26` | `actor` 在类型上可选，漏写只在运行时报错 | 读代码推断 | 建议，不阻塞 |
| 低 | `packages/{db-repositories,launch-readiness,local-server}/package.json` test 脚本 | 桥接仓储与全栈测试只跑 0001-0006 | 读代码推断 | 建议，不阻塞 |
| 低 | `packages/db/migrations/0960_identity_and_tombstone.sql:199-244` | 三张表的保留期删除策略缺少对应的清理入口说明 | 读代码推断 | 建议，不阻塞 |
| 低 | `packages/db/migrations/0970_events_and_audit.sql:6-8` | 事件目录硬编码，需与 core 的 `EVENTS` 同步 | 读代码推断 | 建议，不阻塞 |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-frz04-tests.json`（`ok: true`，21 个文件）
- 数据库包测试：`pnpm --filter @platform/db run test`（PGlite，17 个文件，499 通过、6 跳过）
- 统一验收门禁：`pnpm accept`（见本次任务收尾记录）
