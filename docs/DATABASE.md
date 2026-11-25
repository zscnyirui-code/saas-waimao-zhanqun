# 数据库

规范来源是 `packages/db/migrations/*.sql`。本文件讲约定和分工；表结构本身以 SQL 为准，不在这里抄一遍。
设计依据：方案 §4.4、§4.5、§6，共用规范第 4 节，`claude/规格/02-数据模型.md` 的十条设计规则，`docs/ADR/0002`。

## 1. 引擎与角色

| 用途 | 引擎 |
|---|---|
| 本机运行、预发、生产 | PostgreSQL（本机 18.7，生产 16 及以上），带 pgvector |
| 沙盒内的测试 | PGlite（进程内），每个测试文件一个全新的库 |

迁移脚本只用 PostgreSQL 16 就有的特性，不用 18 才有的函数（例如 `uuidv7()`）。

| 角色 | 谁在用 | 能做什么 |
|---|---|---|
| `app_owner` | 迁移 | 表的所有者。强制行级安全后，它自己也读不到业务数据 |
| `app_login` | 应用进程的连接 | 自己没有任何表权限，只能在事务里切换成下面三个角色 |
| `app_user` | 商户请求、工作流 | 只看得见 `app.tenant_id` 指定的租户 |
| `app_public` | 买家端 | 默认没有任何权限，逐表、逐列授予；只能读已发布内容、写入询盘 |
| `app_platform` | 运营台 | 可跨租户；每次要给出员工与理由，业务层写审计日志 |

应用代码只通过 `@platform/db` 的 `asTenant` / `asPublic` / `asPlatform` 访问数据库，每个事务开头设置角色与租户。没有“不带上下文”的入口。

## 2. 建表约定

1. **租户表**都有 `tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE`，主键 `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`，并加 `UNIQUE (tenant_id, id)` 供别的表做组合外键。
2. **租户内的外键一律带 tenant_id**：`FOREIGN KEY (tenant_id, quote_id) REFERENCES quote (tenant_id, id)`。指向 `tenant` 自身的除外。可空的引用列照样写组合外键。
3. **保护方式统一调函数**（`0005_rls_helpers.sql`），不手写策略与授权：
   - `SELECT app_secure_tenant_table('表名');` 商户可读写本租户的行；
   - `SELECT app_secure_tenant_table('表名', 'SELECT');` 商户只读，由平台或系统写入（计量、对账、风控结论这类不能让商户自己改的）；
   - `SELECT app_secure_platform_table('表名', true);` 平台表，商户可读（价目、行业包、模型端点这类参考数据）；
   - `SELECT app_secure_platform_table('表名');` 平台表，商户不可见；
   - `SELECT app_make_append_only('表名');` 只增不改（流水、事件、审计）。
4. **每张新表在同一个迁移里登记**：`INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES (…);`，`kind` 取 `TENANT` 或 `PLATFORM`，`module` 写方案里的模块编号。
5. **买家端权限**逐表手写，并把登记簿里的 `public_read` 设为真。策略必须限定 `tenant_id = app_tenant_id()`，再加业务条件（例如“已发布”）；能授列级权限就不授整表。不给 `DELETE`。
6. **枚举**用 `text` 加 `CHECK (col IN (…))`，取值用大写下划线。所有状态字段都要有这个约束；状态与流转以共用规范 5.1 节为准。
7. **金额**：`<名称>_minor bigint` 存最小货币单位，配 `currency text CHECK (currency ~ '^[A-Z]{3}$')`。模型成本用 `<名称>_micros bigint`（1 美元 = 1,000,000）。不用 `real`、`double precision`、`money`；比率、置信度用 `numeric(p,s)`。
8. **时间**：`created_at timestamptz NOT NULL DEFAULT now()`；会被修改的表加 `updated_at` 并挂 `touch_updated_at()` 触发器。
9. **只增不改的表**对 `tenant` 的外键不用 `ON DELETE CASCADE`，用默认的限制删除：财务与审计记录的保留期比租户长，清理走专门的保留期任务。
10. **幂等**：凡是接收外部回调或可能被重放的写入，都要有业务唯一键（例如 `UNIQUE (tenant_id, provider, external_event_id)`）。
11. **高敏字段**（令牌、证件号、银行账户）列名以 `_enc` 结尾，存应用层加密后的密文（`bytea`），不存明文；不进日志、不进模型。
12. **个人数据**所在的列在 `COMMENT ON COLUMN` 里标 `PII`，并在表上给出清理依据的日期列（保留期限见共用规范 5.5 节）。
13. 每张表写 `COMMENT ON TABLE`：一句话说明用途，开头带模块编号，例如 `'A5 钱包：每个租户一个，币种开户后不可改'`。
14. 迁移文件里不写 `BEGIN` / `COMMIT`（迁移器会包裹）；已应用的文件不许改，改动另写新迁移。

## 3. 迁移文件的编号与分工

| 编号段 | 域 | 内容 |
|---|---|---|
| `0001`–`0005` | 基线 | 导入的首期脚本、角色、保护函数、登记簿 |
| `0100`–`0199` | A 接入与账户，J5 开源组件治理 | 会话与认证、成员、开通向导、企业验证、钱包与计费、通知、支持；租户与外部系统的映射 |
| `0200`–`0299` | H AI 中台 | 模型路由与资格、同意书、网关密钥、提示词与评估、平台知识、经营助手、常设授权 |
| `0300`–`0399` | B 企业数字资产 | 导入、行业包、证书与证据、产品变体与文案、素材 |
| `0400`–`0499` | C 网站 | 页面与版本、主题、组件登记、编辑锁、改站请求、跳转、质检、域名检查 |
| `0500`–`0599` | D 询盘与客户 | 询盘明细、附件、回复草稿、外发消息、退订、会话与消息、客户与线索 |
| `0600`–`0699` | E 报价与收款 | 报价、订单、条款、支付机构连接、收款计划与请求、支付事件、流水、退款、争议 |
| `0700`–`0799` | F 营销与社媒 | 社媒连接与账号、内容计划、帖子、闸门结果、发布尝试、媒体模板与渲染、视频 |
| `0800`–`0899` | G 数据与洞察 | 统计事件（按月分区）、日汇总、成本日汇总 |
| `0900`–`0949` | I 平台运营与治理 | 工单、反馈、举报、运营队列、员工操作、功能开关 |
| `0950`–`0999` | 跨域 | 跨域外键、收尾 |

**跨域引用的规则。**一个域的迁移只能引用：基线表、本域的表、编号比它小的域的表。要引用编号更大的域里的新表时，本域只建列、不建外键，外键统一放进 `0950_cross_domain_fks.sql`。这样各域可以并行写、各自单独测试。

方案 §6 里“修改”的既有表，由对应域的迁移用 `ALTER TABLE` 完成；“废弃”的表本轮不删（方案 J4：先加新结构，再迁数据，最后删旧结构），只在注释和登记簿里标明。

## 4. 测试

| 文件 | 内容 |
|---|---|
| `tests/invariants.test.ts` | **全库不变量**：每张表都登记、都强制行级安全；租户表的策略都限定租户；租户表之间的外键都带 `tenant_id`；买家端只在登记过的表上有权限；只增不改的表没有改删权限；没有浮点金额 |
| `tests/sql/NNNN_<名称>.sql` | 每个迁移文件配一个同编号的 SQL 断言脚本：跨租户读写被拒、关键约束、状态取值、只增不改、唯一键防重放。写法照 `0001_baseline_rls_and_constraints.sql`：`DO` 块里不满足就 `RAISE EXCEPTION … USING ERRCODE='T0001'`，满足就 `RAISE NOTICE 'ok N: …'`，最后一条 NOTICE 是 `全部测试通过` |
| `tests/client.test.ts`、`tests/migrations.test.ts` | 数据访问层与迁移器 |

每个 SQL 断言脚本在一个全新的、应用了全部迁移的库上运行，自己造种子数据（用 `SET ROLE app_platform` 写入），结束前 `RESET ROLE`。

```bash
pnpm --filter @platform/db run test                                                # 沙盒内，PGlite
node tools/dev/with-db-env.mjs --real -- pnpm --filter @platform/db run test       # 真实 PostgreSQL，需脱离沙盒
node packages/db/scripts/migrate.ts status                                         # 需连真实库
```

## 5. 类型

TypeScript 端的表类型由数据库反向生成（Drizzle），不手写、不让 ORM 生成迁移。ORM 表达不了的约束（组合外键、部分唯一索引、触发器、行级安全）只在 SQL 里。

## 6. 数据分级（方案 §4.4）

`PUBLIC`、`INTERNAL`、`PERSONAL`、`RESTRICTED` 四级。文件在进件时定级，拿不准按 `INTERNAL`。级别决定数据能送往哪些模型端点，由路由函数、数据库触发器、网关密钥白名单三道防线守住；`RESTRICTED` 不送任何第三方模型。
