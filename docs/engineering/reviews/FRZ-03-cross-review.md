# 交叉评审报告：FRZ-03 数据访问层与迁移器（packages/db）

- 任务编号：`FRZ-03`
- 实现作者：`claude`
- 评审作者：`gemini`
- 评审结论：`APPROVED`（第六轮历史审查项全核销，新增两项参数与运行期防御加固已通过锁定测试，并在 `pglite`、`bridge` 与真实 `PostgreSQL 18.7` 全量复验通过）

## 1. 租户隔离

- `0001..0006` 全部业务表启用并 `FORCE ROW LEVEL SECURITY`，租户子表外键全部携带 `tenant_id`；
- `client.ts` 强制每个事务入口设置 `SET LOCAL ROLE`、UUID 格式校验、`search_path = 'public, pg_temp'`、`row_security = 'on'`，并通过 `AsyncLocalStorage` 禁止嵌套事务；
- `driver.ts` 在提交与回滚双路径上核查 `role`、`APP_KEYS`（含 `app.buyer_token` 且与 `TRANSACTION_ONLY_APP_KEYS` 对齐）、临时模式全部对象、持锁游标、监听、咨询锁、预备语句与 `SESSION_SETTINGS_SQL`（`source = 'session'`），发现残留立即丢弃连接并抛出 `ConnectionStateError`。

## 2. 权限矩阵

- `0006_login_roles.sql` 与 `connect.ts` `DB_ENTRIES` 严格分离五类登录角色（`edge`、`admin`、`ops`、`worker`、`all`，`all` 仅限 `APP_PROFILE=local`）；
- `assertAppIdentity` 按闭包核查角色成员关系、无继承权限、无 `ADMIN OPTION`、无 `pg_shdepend` 直接授权或对象所有权（仅放行当前库非转授 `CONNECT`/`TEMPORARY`）、无参数权限与 `CREATE` 权限、预设参数白/黑名单（含 `default_transaction_deferrable`）、英文 `lc_messages` 以及运行期有效 `row_security = 'on'` 与 `session_replication_role = 'origin'`。

## 3. 幂等性

- `migrations.ts` 基于咨询锁 `MIGRATION_LOCK_KEY` 串行执行，校验已应用脚本 SHA-256 与连续递增顺序，重复执行零副作用；
- `testing.ts` 在真实 `PostgreSQL 18.7` 上通过排他咨询锁一次构建模板库并克隆测试库，无 `FORCE` 安全等待会话排空后删库。

## 4. 错误处理

- `CommitOutcomeUnknownError`（`committed = 'unknown'`）严格区分 `COMMIT` 前已出错（确定未提交）、服务器返回普通 5 位 SQLSTATE `ERROR`（确定未提交）与断连/致命/`08`/`57`/翻译严重级别（提交结果不明并丢弃连接）；
- `TransactionClosedError`、`TransactionAbortedError`、`TransactionControlError` 全面拦截跨出回调的句柄复用、吞错继续与自带事务控制语句。

## 5. 敏感数据

- `scram.ts` 本地计算 `SCRAM-SHA-256` 摘要，明文口令不进入 SQL 文本、服务端日志或 `pg_stat_activity`；
- `scram.ts` `connectionHosts` 已修复重复 `?host=` 查询参数解析差异，确保 `APP_PROFILE=local` 下任何非本机主机均被拒绝且错误信息不泄露连接串口令。

## 6. 规格逐条对照

- `.eng/runtime/review/frz03-r5.json` 中全部 `M1..M3`、`L1..L20` 及第五轮末 3 项测试覆盖缺口（`G1`/`G2`/`G3`）均已核销且第五轮既有测试哈希零篡改；
- 12 个数据库测试文件锁定于 `.eng/test-locks/`，并在 `pglite`、`bridge` 与隔离真实 `PostgreSQL 18.7`（基线段与无过滤全量 64 份迁移）全部通过。
