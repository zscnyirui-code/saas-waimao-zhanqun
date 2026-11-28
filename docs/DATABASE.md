# 数据库

规范来源是 `packages/db/migrations/*.sql`。本文件讲约定和分工；表结构本身以 SQL 为准，不在这里抄一遍。
设计依据：方案 §4.4、§4.5、§6，共用规范第 4 节，`claude/规格/02-数据模型.md` 的十条设计规则，`docs/ADR/0002`、`docs/ADR/0006`。

## 1. 引擎与身份

| 用途 | 引擎 |
|---|---|
| 本机运行、预发、生产 | PostgreSQL（本机 18.7，生产 16 及以上），带 pgvector |
| 沙盒内的测试 | PGlite 0.5.16（进程内，PostgreSQL 18 的内核），每个测试文件一个全新的库 |

迁移脚本只用 PostgreSQL 16 就有的特性，不用 18 才有的函数（例如 `uuidv7()`）。

**行级安全角色**（都不能登录）：

| 角色 | 谁在用 | 能做什么 |
|---|---|---|
| `app_user` | 商户请求、租户内程序步骤 | 只看得见 `app.tenant_id` 指定的租户；程序会话由 `app_is_program_session()` 判定（`R-035`） |
| `app_public` | 买家端 | 默认没有任何权限，逐表、逐列授予；只能读已发布内容、写入买家发起的当前租户记录（`R-049`） |
| `app_platform` | 运营台、平台级的后台任务 | 可跨租户；每次要给出员工与理由，业务层或触发器写审计日志 |
| `app_auth` | 登录与认证流程（选定租户前） | 只碰身份与邀请表，策略按事务级 `app.lookup_*` 或 `app_user_id()` 精确放行单行（`R-036`） |
| `app_retention` | 到期清理定义者函数 | 无登录且不授给任何登录角色；只在到期清理表上有带法定下限策略的 `SELECT, DELETE`（`R-054`） |

**连接身份**：

| 身份 | 谁在用 | 说明 |
|---|---|---|
| `app_owner` | 迁移、测试里造数据 | 表的所有者，**不是超级用户**。业务表强制了行级安全，它不切角色时一行也读不到；能 `SET ROLE` 到行级安全角色做数据修复，但不继承它们的权限 |
| `app_login_edge` | 买家站点与买家端接口 | 只能切到 `app_public` |
| `app_login_admin` | 商户后台 | 只能切到 `app_user`、`app_auth` |
| `app_login_ops` | 平台运营台 | 只能切到 `app_platform`、`app_auth` |
| `app_login_worker` | 工作流与回调接口 | 能切到 `app_user`、`app_platform` |
| `app_login` | 本机与测试的全功能进程 | `app_user`、`app_public`、`app_platform`、`app_auth` 都能切。生产环境不给它设口令，无法登录 |

登录角色自己没有任何表权限、不继承任何权限。口令不写在迁移里，由部署脚本设置，发给数据库的是 SCRAM-SHA-256 摘要而不是明文。

应用代码只通过 `@platform/db` 的 `asTenant` / `asPublic` / `asPlatform` / `asAuth` / `asSystem` 访问数据库，每个事务开头设置角色与上下文（四种会话身份见 `R-035`、`R-036`）。没有“不带上下文”的入口：包的主入口不导出裸驱动。入口由 `connectFromEnv({ entry })` 建立，它在启动时核对一次连接身份——超级用户、库所有者、能绕过行级安全的、与进程类型对不上的登录角色，一律拒绝启动。

启动时身份核对的范围（`packages/db/src/connect.ts`，用例在 `tests/connect.test.ts`）：

- 不是超级用户，不能绕过行级安全，没有复制权限，不能建角色、建库，`rolinherit` 为假；
- 成员关系按闭包算：经任何一条成员关系链能到的角色恰好是这类进程的那几个，每个都能切过去（`SET`），没有一个能不切角色就直接用（继承）；
- 对任何角色都没有 `ADMIN OPTION`（直接的 `pg_auth_members.admin_option`，或经成员关系链间接拿到的）：否则被注入的进程能把自己的角色永久转授给别的登录角色；
- 所有权与直接授权一次看全（`pg_shdepend` 里引用登录角色的“拥有”与“授权”记录，不分对象种类、不分库，列级授权、序列、运算符、排序规则都在内），**只放行当前数据库上直接授给它、不带转授权的 `CONNECT` 与 `TEMPORARY`**；
- 没有参数权限（`pg_parameter_acl`，直接授给它的或授给 `PUBLIC` 的都算；例如能设 `session_replication_role` 就能让触发器和外键检查失效）；
- 在任何模式（临时模式除外）和当前数据库上都没有 `CREATE` 权限，含经 `PUBLIC` 得到的。从 PostgreSQL 14 及更早版本升级上来的库，`public` 模式可能还留着 `PUBLIC` 的 `CREATE`，要先 `REVOKE CREATE ON SCHEMA public FROM PUBLIC`；
- **预设参数**（`ALTER ROLE … SET`、`ALTER DATABASE … SET` 写进 `pg_db_role_setting` 的默认值）：它们在登录时生效，来源是 `user` / `database` 而不是 `session`，事务结束后的残留检查看不到——一条 `ALTER ROLE 登录角色 SET app.tenant_id = '…'` 就是跨进程、跨重启的默认租户。登录角色自己的预设（不论限定在哪个库）只许用 `statement_timeout`、`lock_timeout`、`idle_in_transaction_session_timeout`、`idle_session_timeout`、`transaction_timeout`、`work_mem`、`application_name`、`jit`，别的一律拒绝；当前库的库级预设，以及 `ALTER ROLE ALL SET` 留下的全体角色预设（同样作用于登录角色；决定里没点名，按同一类风险一并核对），不许有 `app.*` 键和 `role`、`session_authorization`、`search_path`、`session_replication_role`、`row_security`、`default_transaction_read_only`、`default_transaction_isolation`，别的放行（例如运维给整个库设的 `statement_timeout`、`TimeZone`）。键名不区分大小写，报错只列键名、不列值；别的库的库级预设只作用于那个库，不管；
- **服务器消息语言** `lc_messages` 必须是 `C`、`POSIX` 或以 `en` 开头（不区分大小写；`C.UTF-8` 这类写法也不放行，统一改成 `C`）。提交结果的分类要看严重级别，而 node-postgres（pg-protocol）只带出会被翻译的 `S` 字段、拿不到不翻译的 `V` 字段：消息被翻译后，服务器明确拒绝的提交也会被当成“结果不明”。不符就拒绝启动，报错里说明要在服务器配置里设 `lc_messages = 'C'`（本机库 `.data/pg/postgresql.conf` 里已经是 `C`）。

报错里列对象（直接授权、预设参数等）时按描述文本以 `C` 排序规则排序、只列前 8 项，同一个库每次启动列出的都一样。

核对只在启动时做一次；运行中有人改了授权或预设，要重启进程才会被发现。多库集群里“登录角色在别的库里拥有对象或拿到授权”也会被拒绝（`pg_shdepend` 是全集群共用的），但沙盒里的用例只覆盖了单个库。PGlite 只有一个会话、不会重新登录，预设参数在沙盒里从不真正生效，用例只核对目录里的条目；PGlite 也没有消息翻译，`lc_messages` 一项用 `SET lc_messages` 造形状来测。

用例的写法：逐项的用例都在能通过核对的基准形状上只多加一处违规。但一处违规常常同时触犯几项检查（例如直接授给登录角色的模式 `CREATE` 权限，同时也是一条直接授权），只断言“被拒绝”钉不住其中任何一项。所以 `tests/connect.test.ts` 第六轮起逐项断言这一项自己的报错片段、并断言报错里没有别的项，形状也尽量选只有这一项拦得下的（经 `PUBLIC` 授予的模式 `CREATE`、数据库 `CREATE`、参数权限，带转授权的 `CONNECT`，经成员关系链间接拿到的 `ADMIN OPTION`）。

环境变量：`DATABASE_URL` 是应用登录角色的连接串，`DB_ENTRY` 是进程类型；`DATABASE_OWNER_URL` 是库所有者的连接串，只给迁移脚本。两者不混用。

## 2. 事务与取值的语义

`@platform/db` 把两种驱动（真实库用的 node-postgres、测试用的 PGlite）拉齐到同一套语义，由 `tests/driver.test.ts` 钉住：

| 事项 | 规则 |
|---|---|
| `bigint`、`count(*)` | 取回是 `number`；超出安全整数范围直接报错（要大数就在 SQL 里转成 `text` 或 `numeric`） |
| `numeric`、`sum(bigint)` | 取回是字符串，不经过浮点 |
| 数组 | `int8[]` 的元素是 `number`；`numeric[]`、`interval[]`、`date[]` 的元素是字符串（`numeric[]` 同样不经过浮点）；空值是 `null` |
| `date` | 取回是 `'YYYY-MM-DD'` 字符串，不随进程时区偏移 |
| `timestamptz` | 取回是 `Date`。不用不带时区的 `timestamp`（不变量测试会拦） |
| `json` / `jsonb` 参数 | 传对象或已经 `JSON.stringify` 的字符串；**数组要先 `JSON.stringify`**（直接传数组会被当成 PostgreSQL 数组） |
| `rowCount` | 有返回行时是行数，否则是受影响的行数 |
| 一条 `query` | 只能有一条语句；多语句只有迁移和测试脚本的 `exec`（以及迁移器专用的 `execInTransaction`）能用 |
| 事务句柄 `tx` | 事务结束即失效：带出回调再用会报 `TransactionClosedError`，不会落进别的事务 |
| 事务里语句出错 | 不能接住了当没事——PostgreSQL 的事务此时已中止，提交会报 `TransactionAbortedError`。要忽略某个错误，就别让它发生（`ON CONFLICT DO NOTHING` 之类） |
| 事务里的 `SET` | 只许 `SET LOCAL`。`SET TRANSACTION …`（不带 `LOCAL` 也行）不算残留：`transaction_isolation`、`transaction_read_only`、`transaction_deferrable` 每个事务开头都从 `default_transaction_*` 重新取值，带不到下一个事务；`default_transaction_*` 照查，会话级的 `SET SESSION CHARACTERISTICS` 拦得住。事务结束后驱动检查连接（范围见下一行），有残留就报 `ConnectionStateError`，那条连接直接丢弃（PGlite 只有一个会话，逐项复位） |
| 残留检查的范围 | 查：角色；`APP_KEYS`（`packages/db/src/driver.ts`）列出的 `app.*` 占位变量——`app.tenant_id`、`app.user_id`、`app.staff_id`、`app.access_reason`、`app.buyer_token`；临时模式里的**任何对象**（临时表、视图、序列、函数、域、枚举等类型、运算符、排序规则……按 `pg_depend` 里对临时模式的依赖来数，不按种类列清单）；`WITH HOLD` 游标；`LISTEN`；会话级咨询锁；比这条连接第一次使用时多出来的预备语句；以及**全部会话级来源的设置**（`pg_settings` 里 `source = 'session'` 的，与这条连接第一次用于事务时的样子比；不按清单逐项比，清单外的 `client_encoding`、`row_security` 等同样拦得住；配置文件来源的不算，服务器重载配置不会误报）。**不查**：`APP_KEYS` 以外的 `app.*` 和别的占位变量（它们不在 `pg_settings` 里，没法全部列出来比）——策略或函数要读一个新的 `app.*` 键，必须同时把它加进 `APP_KEYS`，`tests/session-residue.test.ts` 扫描迁移里所有 `current_setting('app.…')` 把关（只在事务内用、事务结束即失效的迁移器暗号 `app.migration_token` 单列在 `TRANSACTION_ONLY_APP_KEYS`）；`setseed()` 留下的随机数种子这类后端内部状态——**SQL 里不要用 `random()` 生成令牌、验证码这类安全相关的值**（前一个请求可以在同一条连接上 `setseed()`，让之后的 `random()` 可预测），要随机值用 `gen_random_uuid()` 或应用层的 `node:crypto` |
| 提交结果 | 提交与之后的连接检查分两次往返。正常返回就是已提交；`ConnectionStateError` 的 `committed` 为真表示数据已经提交、只是连接上有残留，**不要重试**。**发 COMMIT 之前**驱动先看借出的连接有没有出过错（回调执行期间会话被 `idle_in_transaction_session_timeout` 掐断、网络中断等，node-postgres 会在连接上发 `error`）：出过错就一定没提交——COMMIT 根本发不出去——驱动不发 COMMIT，丢弃连接，抛出连接上记录的**原错误**（例如 FATAL `25P03` 或套接字错误），不包装成“结果不明”。这一步必须在发之前做：node-postgres 断线时先在连接上发 `error`、再让进行中的查询失败，COMMIT 出错之后再看就分不清“没发出”与“发出后断线”。COMMIT 发出之后出错分两类：**服务器拒绝提交**（返回普通 `ERROR`，带 SQLSTATE，类别不是 `08` 连接异常、也不是 `57` 操作员干预，例如延迟检查的约束冲突、序列化失败）时一定没提交，错误原样抛出；**连接中断或致命错误**（没有 SQLSTATE 的连接层错误、没有 SQLSTATE 的 `DatabaseError`，`08` 类，`57` 类整类如 `57P01`、`57P02`、`57P03`、`57014`，严重级别是 `FATAL` 或 `PANIC` 的）时**结果不明**——服务器可能已经提交、只是应答没送到（同步复制等待中被 `57P01` 掐断时本地其实已经提交），驱动抛 `CommitOutcomeUnknownError`（`committed: 'unknown'`，`cause` 是原错误），连接丢弃。所以写入要靠业务唯一键或幂等键保证可重试（第 3 节第 10 条），做不到的先查结果再决定是否重试。严重级别按服务器回的 `S` 字段判断，它会随 `lc_messages` 翻译，认不出（例如“错误”）就按结果不明处理（宁可保守）；服务器的 `lc_messages` 必须是英文，由启动时的身份核对把关（第 1 节）。迁移器用的是同一套分类（第 4 节） |
| 搜索路径 | 每个带上下文的事务把 `search_path` 设成 `public, pg_temp`：临时表排在最后，同名临时表盖不住真表 |
| 自己结束事务 | 回调里发 `COMMIT`、`ROLLBACK`、`END`、`BEGIN`、`START TRANSACTION`、`PREPARE TRANSACTION` 等直接报 `TransactionControlError`（事务照常回滚）。按词识别：开头的空白、分号、行注释（到换行或回车为止）与可嵌套的块注释先跳过，关键字之间夹的空白和注释同样跳过。部分回滚用 `SAVEPOINT` 与 `ROLLBACK [WORK] TO [SAVEPOINT]`，关键字之间夹注释也照常放行 |
| 连接中途断开 | 数据库重启、网络中断、会话被超时掐断时，借出的连接上有错误监听：事务以错误结束，进程不退出，出过错的连接不放回池里。回调执行期间断开、回调照常返回的，调用方拿到的是连接上记录的原错误（没提交，见上面“提交结果”） |
| 嵌套 | 不允许在事务里再开带上下文的事务；把 `tx` 传下去 |
| 连接池上限 | 迁移器持咨询锁时独占一条连接，池的上限至少要是 2 |
| 检查的开销 | 每个事务结束多一次往返（状态检查不和提交合并，才分得清“已提交”与“结果不明”）。检查本身要物化一次 `pg_settings`（约 400 行，大头），查一次 `pg_locks`；临时对象一项在这条连接没建过临时模式时直接短路为 0，建过时走 `pg_depend` 的引用索引。PGlite（全部迁移）上实测：检查约 0.86 毫秒/次（第四轮之前的写法约 1.4 毫秒），其中 `pg_settings` 约 0.58 毫秒，`SELECT 1` 约 0.1 毫秒。真实库上 `pg_locks` 要依次拿各后端的快速路径锁、再同时持有锁管理器的全部分区锁，连接越多越重——上线前要压测；真要省，可以把会话级咨询锁的检测换成每个事务后无条件执行 `pg_advisory_unlock_all()`（只动本后端），检测只留在测试里 |

## 3. 建表约定

1. **租户表**都有 `tenant_id uuid NOT NULL REFERENCES tenant(id) ON DELETE CASCADE`，主键 `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`，并加 `UNIQUE (tenant_id, id)` 供别的表做组合外键。
2. **租户内的外键一律带 tenant_id**：`FOREIGN KEY (tenant_id, quote_id) REFERENCES quote (tenant_id, id)`。指向 `tenant` 自身的除外。可空的引用列照样写组合外键。
3. **保护方式统一调函数**（`0005_rls_helpers.sql`），不手写策略与授权：
   - `SELECT app_secure_tenant_table('表名');` 商户可读写本租户的行；
   - `SELECT app_secure_tenant_table('表名', 'SELECT');` 商户只读，由平台或系统写入（计量、对账、风控结论这类不能让商户自己改的）；
   - `SELECT app_secure_platform_table('表名', true);` 平台表，商户可读（价目、行业包、模型端点这类参考数据）；
   - `SELECT app_secure_platform_table('表名');` 平台表，商户不可见；
   - `SELECT app_make_append_only('表名');` 只增不改（流水、事件、审计）。
4. **每张新表在同一个迁移里登记**：`INSERT INTO table_registry (table_name, kind, module, append_only, public_read, note) VALUES (…);`，`kind` 取 `TENANT` 或 `PLATFORM`，`module` 写方案里的模块编号。（`INTERNAL` 只有迁移器自己的两张表：`schema_migration`、`table_registry`，它们启用行级安全但不强制，因为要由迁移写入。）
5. **买家端权限**逐表手写，并把登记簿里的 `public_read` 设为真。策略必须限定 `tenant_id = app_tenant_id()`，再加业务条件（例如“已发布”）；能授列级权限就不授整表。不给 `DELETE`。
6. **枚举**用 `text` 加 `CHECK (col IN (…))`，取值用大写下划线。所有状态字段都要有这个约束。**状态的取值以 `packages/core/src/state-machines.ts` 为准**（它对应共用规范 5.1 节的十二个状态机），角色的取值以 `packages/core/src/authz.ts` 为准；两边一致由 `packages/db/tests/core-alignment.test.ts` 核对（随 FRZ-04 全量建表补上，在此之前基线迁移里的旧取值还没跟上）。
7. **金额**分两种单位（ADR-0006）：
   - 经过支付机构的钱（报价、收款、充值、退款）：`<名称>_minor bigint` 存最小货币单位，配 `currency text CHECK (currency ~ '^[A-Z]{3}$')`。
   - 模型用量的成本与钱包流水：`<名称>_micros bigint`，单位是币种的百万分之一（成本以美元计：1 美元 = 1,000,000）。单次模型调用常常不足一分钱，按分取整会多扣。
   - 不用 `real`、`double precision`、`money`；比率、置信度、汇率用 `numeric(p,s)`。
8. **时间**：一律 `timestamptz`。`created_at timestamptz NOT NULL DEFAULT now()`；会被修改的表加 `updated_at` 并挂 `touch_updated_at()` 触发器。只有日期没有时刻的用 `date`。
9. **只增不改的表**对 `tenant` 的外键不用 `ON DELETE CASCADE`，用默认的限制删除：财务与审计记录的保留期比租户长，清理走专门的保留期任务。
10. **幂等**：凡是接收外部回调或可能被重放的写入，都要有业务唯一键（例如 `UNIQUE (tenant_id, provider, external_event_id)`）。
11. **高敏字段**（令牌、证件号、银行账户）列名以 `_enc` 结尾，存应用层加密后的密文（`bytea`），不存明文；不进日志、不进模型。
12. **个人数据**所在的列在 `COMMENT ON COLUMN` 里标 `PII`，并在表上给出清理依据的日期列（保留期限见共用规范 5.5 节）。
13. 每张表写 `COMMENT ON TABLE`：一句话说明用途，开头带模块编号，例如 `'A5 钱包：每个租户一个，币种开户后不可改'`。
14. 迁移文件里不写任何事务控制语句（`BEGIN`、`COMMIT`、`END`、`ROLLBACK`、`SAVEPOINT` 等，迁移器会包裹并且会检查）；函数体用 `$$ … $$` 包起来，不用 `BEGIN ATOMIC` 写法。
15. 迁移由不带超级权限的库所有者执行。迁移里**不要假设自己是超级用户**：建扩展、改系统设置这类事不放在迁移里（pgvector 由部署脚本预先装好，迁移里只写 `CREATE EXTENSION IF NOT EXISTS`）。

## 4. 迁移文件的编号

分两个阶段，规则不同。

**冻结期（现在）：各域并行建表，按域分段。**

| 编号段 | 域 | 内容 |
|---|---|---|
| `0001`–`0099` | 基线 | 导入的首期脚本、角色、保护函数、登记簿、登录角色、`0007` 核心常量与会话镜像函数 |
| `0100`–`0199` | A 接入与账户，J5 开源组件治理 | 会话与认证、成员、开通向导、企业验证、钱包与计费、通知、工单/帮助文章/反馈（A7）、计量与成本（`cost_daily`、`provider_usage_daily`）；租户与外部系统及渠道账户（`channel_account`）映射 |
| `0200`–`0299` | H AI 中台 | 模型路由与资格、同意书、网关密钥（`gateway_key`）、提示词与评估、平台知识、经营助手、常设授权 |
| `0300`–`0399` | B 企业数字资产 | 导入、行业包、证书与证据、产品变体与文案、素材 |
| `0400`–`0499` | C 网站 | 页面与版本、主题、组件登记、编辑锁、改站请求、跳转、质检、域名检查 |
| `0500`–`0599` | D 询盘与客户 | 询盘明细、附件、回复草稿、外发消息、退订、会话与消息、客户与线索 |
| `0600`–`0699` | E 报价与收款 | 报价、订单、条款、支付机构连接、收款计划与请求、支付事件、流水、退款、争议 |
| `0700`–`0799` | F 营销与社媒 | 社媒连接与账号、内容计划、帖子、闸门结果、发布尝试、媒体模板与渲染、视频 |
| `0800`–`0899` | G 数据与洞察 | 统计事件（按月分区）、日汇总、社媒指标、经营周报 |
| `0900`–`0949` | I 平台运营与治理 | 审计摘要、举报、运营队列、员工操作、处置、功能开关、合规与演练、受限目的地（`0945`）、官网租户（`0946`） |
| `0950`–`0999` | 跨域整合 | 跨域组合外键（`0950`）、认证查找策略收紧与登录角色授权（`0955`）、系统员工与 `app_retention` 清理通道（`0960`） |

跨域引用的规则：一个域的迁移只能引用基线表、本域的表、编号比它小的域的表。要引用编号更大的域里的新表时，本域只建列、不建外键，外键统一放进 `0950_cross_domain_fks.sql`。这样各域可以并行写、各自单独测试（`PLATFORM_DB_ONLY_RANGE=0300-0399` 只对测试生效：只应用“基线加这一段”）。

**冻结之后：一条线往后加。**全量建表完成并打了检查点之后，`0100`–`0999` 封存，新迁移从 `1000` 起全局递增，文件名带上模块（`1003_d2_inquiry_labels.sql`）。迁移器强制“只许往后加”：新文件的编号必须比库里已应用的都大，已应用的文件不许改、不许删、不许改名。这样全新的库和已有的库走的是同一个顺序。

**本机的开发库对不上时**（开发期间改了已应用的迁移，或者并行建表期间先应用了高编号段）：迁移器会拒绝继续。本机库没有要保留的数据，直接重建：

```bash
node tools/dev/db-reset.mjs --yes-drop-local-dev-db     # 需脱离沙盒；只动本项目 .data/pg 里的开发库
```

**迁移的提交结果**：每个文件连同登记记录在同一个事务里。迁移器把 `BEGIN`、文件内容、暗号检查、登记一次发给数据库，最后的 `COMMIT` 单独一次往返（驱动的 `execInTransaction`），出错按与带上下文的事务相同的分类（第 2 节“提交结果”）：文件内容出错、`COMMIT` 发出之前连接就已出错、服务器拒绝提交（例如延迟检查的约束冲突），都报“迁移 X 失败，已回滚”；`COMMIT` 发出后连接中断、会话被终止这类**结果不明**的，抛 `CommitOutcomeUnknownError`，信息写明“迁移 X 的提交结果不明，先运行 migrate status 核对再决定是否重跑”——文件和登记要么都已生效、要么都没有，`status` 里它已登记就是生效了，仍在待应用里再运行 `up`。两种情况后面的迁移都不再执行。PGlite 是进程内引擎，没有“应答在路上丢了”这回事，`COMMIT` 出错一律是服务器拒绝。

**口令档位**：迁移脚本 `packages/db/scripts/migrate.ts up` 在应用迁移之后按环境变量给各登录角色设口令（发给数据库的是摘要）。全功能的 `app_login` 只给本机：只有显式 `APP_PROFILE=local` 才给它设口令，并用 `ALTER ROLE app_login LOGIN PASSWORD …` 恢复登录（以前按线上档位跑过、被设成 `NOLOGIN` 的也能恢复）；没写或写了别的都按线上处理，把它设成 `NOLOGIN`，此时再给 `PG_APP_PASSWORD` 就直接报错。口令计划在连库之前就算好：档位不对时先失败，一个迁移都不应用、哪个角色都不改。**本机档位只能用于本机数据库**：`APP_PROFILE=local` 时 `DATABASE_OWNER_URL` 连向的主机必须是 `localhost`、`127.0.0.1`、`::1` 或 Unix 套接字目录（按 node-postgres 的解析规则：URL 的 `?host=` 优先，其次是主机名，`%2F` 编码的路径算套接字；都没写时取 `PGHOST`，再没有就是 `localhost`），否则在连库之前报错退出（退出码 2），不论哪个命令、给没给口令，一个迁移都不应用、哪个角色都不改、一条 SQL 都不发；报错里只写主机，不写连接串。本机工具 `tools/dev/stack.mjs`、`tools/dev/db-reset.mjs`、`tools/dev/with-db-env.mjs` 都显式传 `APP_PROFILE=local`、连的都是 `127.0.0.1`（后两个在调用者设了别的档位时拒绝运行）。

方案 §6 里“修改”的既有表，由对应域的迁移用 `ALTER TABLE` 完成；“废弃”的表本轮不删（方案 J4：先加新结构，再迁数据，最后删旧结构），只在注释和登记簿里标明。

## 5. 测试

三种引擎，测试里的身份都和线上一致（迁移用不带超级权限的所有者，应用入口用登录角色）：

| `TEST_DB` | 是什么 | 在哪能跑 |
|---|---|---|
| `pglite`（默认） | 进程内的 PGlite，直接驱动 | 沙盒内 |
| `bridge` | 同一个 PGlite，但应用入口走真实的 node-postgres 驱动和连接池，经内存里的一条管道相连，不占端口 | 沙盒内。数据访问层和驱动语义的测试默认两种都跑 |
| `real` | 真实 PostgreSQL 上的一个临时库，从模板库克隆（见下） | 要连本机端口，需脱离沙盒 |

**真实库的模板库**（`packages/db/src/testing.ts`）：角色是整个集群共用的，以前每个测试文件各建一个库、各跑一遍全部迁移，并行时迁移里“先查不存在再建角色”的 `DO` 块互相竞争（`23505`，`pg_authid_rolname_index`），整套也要八分钟上下。现在按迁移文件集合（文件名与内容哈希）的哈希建一个模板库 `platform_test_tpl_<哈希>`，同一组迁移只建一次，测试库都用 `CREATE DATABASE … TEMPLATE` 克隆，角色只在建模板时创建一次。互斥靠维护连接（`TEST_DATABASE_URL`）上的会话级咨询锁：所有测试进程的维护连接连的是同一个库，所以跨进程有效——克隆持共享锁（可以同时克隆），建模板、删旧模板持排他锁（等正在进行的克隆做完）。模板先建在临时名字下、迁移成功后再改名，半途失败不会留下“看起来建好了”的模板；建新模板时顺手删掉本工具前缀下的旧模板和建到一半的残骸，别的库一概不动。迁移文件变了，模板名跟着变，旧模板下次建新模板时被删掉。同时跑两组不同迁移的真实库测试（例如一个带 `PLATFORM_DB_ONLY_RANGE`、一个不带）会互相替换模板，只是变慢，三次都没克隆成功才报错。迁移文件里建角色的 `DO` 块改为捕获 `duplicate_object` 与 `unique_violation`，留给 FRZ-04 整合时做。

**收尾**：先结束测试库上的所有连接池，再轮询 `pg_stat_activity`，等测试库上带用户的会话全部消失（最多 10 秒）再不带 `FORCE` 地 `DROP DATABASE`。原因：连接池的 `end()` 不等后端进程退出就返回（pg-pool 对每条连接调 `client.end()` 但不等它完成），被丢弃的连接也一样；这时 `DROP … WITH (FORCE)` 要去终止那些还没退出的登录角色后端，而库所有者无权终止它们，就报 `permission denied to terminate process`（第五轮在真实库上 `client.test.ts` 收尾时就是这样，推断它最后一个用例并发开了 8 条连接，退出得慢）。已经从 `pg_stat_activity` 消失、还在退出途中的后端由 `DROP` 自己等（PostgreSQL 最多等 5 秒）。超时仍有会话就报错，列出它们的 `usename`、`application_name`、`state`（不列查询文本；库所有者看不到登录角色会话的 `state`，显示为“看不到状态”），报错前仍试一次 `WITH (FORCE)` 免得留下垃圾库。这两处都只在真实库上能验证。

| 文件 | 内容 |
|---|---|
| `tests/invariants.test.ts` | **全库不变量**：每张表都登记、都强制行级安全；租户表的策略都限定租户；租户表之间的外键都带 `tenant_id`；买家端只在登记过的表上有权限；只增不改的表没有改删权限；没有浮点金额；没有不带时区的时间；各登录角色只能切到自己那几个角色；所有者不继承 |
| `tests/sql/NNNN_<名称>.sql` | 每个迁移文件配一个同编号的 SQL 断言脚本：跨租户读写被拒、关键约束、状态取值、只增不改、唯一键防重放。写法照 `0001_baseline_rls_and_constraints.sql`：`DO` 块里不满足就 `RAISE EXCEPTION … USING ERRCODE='T0001'`，满足就 `RAISE NOTICE 'ok N: …'`，最后一条 NOTICE 是 `全部测试通过` |
| `tests/client.test.ts` | 带上下文的入口：隔离、回滚、句柄失效、提交校验、残留检测、嵌套、入口开放范围 |
| `tests/session-safety.test.ts` | 会话安全：各类残留（临时对象、游标、LISTEN、咨询锁、预备语句、清单外的会话设置）、同名临时表、回调里的事务控制语句（含关键字之间夹注释）、事务中途断连、回调抛错后的残留、pg 驱动的 exec 与咨询锁、数组字面量 |
| `tests/session-residue.test.ts` | 残留检查的边界：事务级参数不算残留，会话级的 `SET SESSION CHARACTERISTICS`（只读、隔离级别、`DEFERRABLE`）算；临时模式里的任何对象、`APP_KEYS` 的每个键都算；迁移读的 `app.*` 键都在 `APP_KEYS` 里，测试自带的事务内清单与 `TRANSACTION_ONLY_APP_KEYS` 一致；`SESSION_SETTINGS_SQL` 用替身表核对两个过滤条件；回调抛错走回滚路径时同样查残留，pglite 读状态失败后会话照样复位；比较用的纯函数 |
| `tests/commit-outcome.test.ts` | 提交结果：服务器拒绝提交与结果不明的区分（脚本化的假连接池，含被翻译的严重级别、没有 SQLSTATE 的 `DatabaseError`；加上真实 node-postgres 在 COMMIT 之后断线）、COMMIT 发出之前连接就已出错时抛原错误、提交后读状态失败、exec 回滚失败时丢弃连接 |
| `tests/driver.test.ts` | 两种驱动的取值与传参语义一致 |
| `tests/migrations.test.ts` | 迁移器：原子性、不许改、不许删、顺序、事务控制语句（与 PostgreSQL 的词法一致）、编号段、最后一步 COMMIT 出错的分类 |
| `tests/migrate-script.test.ts` | 迁移脚本与本机工具的口令档位：先算口令计划再动库、本机档位恢复 `app_login` 的登录、本机档位只能连本机库、本机工具显式传 `APP_PROFILE=local`（别的档位拒绝运行） |
| `tests/connect.test.ts` | 启动时的连接身份核对（在能通过核对的基准形状上逐项加违规，断言这一项自己的报错片段且没有别的项；含预设参数、`lc_messages`、报错里对象的排序）；口令摘要与 PostgreSQL 自己算的一致 |
| `tests/docs-contract.test.ts` | 本文件与驱动注释里关于提交结果、残留检查范围的说法 |

每个 SQL 断言脚本在一个全新的、应用了全部迁移的库上以库所有者的身份运行，自己造种子数据（用 `SET ROLE app_platform` 写入），结束前 `RESET ROLE`。

```bash
pnpm --filter @platform/db run test                                                # 沙盒内：pglite 与 bridge
node tools/dev/with-db-env.mjs --real -- pnpm --filter @platform/db run test       # 真实 PostgreSQL，需脱离沙盒
DATABASE_OWNER_URL=… node packages/db/scripts/migrate.ts status                    # 需连真实库
```

## 6. 类型

TypeScript 端的表类型由数据库反向生成，不手写、不让 ORM 生成迁移。ORM 表达不了的约束（组合外键、部分唯一索引、触发器、行级安全）只在 SQL 里。

## 7. 数据分级（方案 §4.4）

`PUBLIC`、`INTERNAL`、`PERSONAL`、`RESTRICTED` 四级。文件在进件时定级，拿不准按 `INTERNAL`。级别决定数据能送往哪些模型端点，由路由函数、数据库触发器、网关密钥白名单三道防线守住；`RESTRICTED` 不送任何第三方模型。类型与判定函数在 `packages/core/src/data-level.ts`。
