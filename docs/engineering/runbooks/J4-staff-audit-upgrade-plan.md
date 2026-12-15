# J4：保留早期员工审计的数据库如何判定能否升级

**先查，后同步代码或重启。** 若目标包含尚未执行的 `0900_i3_audit_log.sql`，旧库已有 `STAFF` 审计，停止升级。即使旧行有 `actor_id` 和 `metadata.reason` 也一样。不要在保留库上试跑迁移来判断。

## 进入条件

- **一次性夹具**：仅限已确认隔离、无真实历史、可丢弃的合成测试库。下方失败复现只允许在这种库中做。空库成功不能替代保留库验收。
- **保留库**：含业务、审计或其他须保留数据的库。测试服也可能是保留库；不能确认用途时按保留库处理并暂停。由总控核准维护窗口、冻结相关写入和自动部署及重启，授权值班人确认准确的环境、库、`public` 模式、源版本及目标完整提交 SHA，并按审计要求记录这次只读操作。本文不授予查库、切角色、恢复或部署权限。
- 先按[迁移历史预检](J4-migration-upgrade-preflight.md)核对同一库的完整登记与目标文件名、摘要和顺序；只接受可信、匹配的历史。本文适用已有 `0001` 至 `0006` 完整基线且目标含 0900 的库。来源不明、清单异常、有表无登记、变更中或取证后又有写入，均停止并重新核对。退出码 0 只表示未发现文件冲突。

## 只读核验

在同一冻结窗口，用**本就获准**读取该库完整审计汇总、可切换到 `app_platform` 的专用连接按顺序执行。不要用租户视图、普通所有者直查或为此追加授权。[基线行级安全](../../../packages/db/migrations/0002_rls.sql)会使未切角色的所有者看不到旧行；[角色定义](../../../packages/db/migrations/0006_login_roles.sql)只允许已有成员资格的会话切换。迁移登记另按上一步读取，不由平台角色代查。

```sql
BEGIN READ ONLY;
SET LOCAL ROLE app_platform;
SELECT count(*) AS staff_rows,
       (SELECT count(*) FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'audit_log'
           AND column_name IN ('staff_id', 'access_reason', 'request_id')) AS staff_columns
FROM public.audit_log
WHERE actor_type = 'STAFF'
HAVING current_user = 'app_platform'
   AND pg_catalog.current_setting('transaction_read_only') = 'on'
   AND pg_catalog.has_table_privilege('public.audit_log', 'SELECT')
   AND pg_catalog.row_security_active('public.audit_log'::regclass)
   AND EXISTS (
     SELECT 1 FROM pg_catalog.pg_class
      WHERE oid = 'public.audit_log'::regclass AND relkind = 'r'
        AND relrowsecurity AND relforcerowsecurity
   )
   AND EXISTS (
     SELECT 1 FROM pg_catalog.pg_policies
      WHERE schemaname = 'public' AND tablename = 'audit_log'
        AND policyname = 'platform_read' AND permissive = 'PERMISSIVE'
        AND cmd = 'SELECT' AND roles = ARRAY['app_platform']::name[] AND qual = 'true'
   )
   AND NOT EXISTS (
     SELECT 1 FROM pg_catalog.pg_policies
      WHERE schemaname = 'public' AND tablename = 'audit_log'
        AND permissive = 'RESTRICTIVE' AND cmd IN ('ALL', 'SELECT')
   );
ROLLBACK;
```

只取一行、两个非负整数。失败时回滚并关闭专用连接。**无结果不是零**：执行出错、权限或可见性不完整、角色或策略与基线不符、结果缺失或不唯一，一律停升。只在受控记录中保留汇总及对应版本、时间、审批号，不导出员工、客户、理由或审计正文。

| 同一份可信历史 | `staff_columns` | `staff_rows` | 处置 |
|---|---:|---:|---|
| 0900 待执行 | 0 | 大于 0 | **停止**。保护原库与备份，请总控和审计负责人制定兼容方案。 |
| 0900 待执行 | 0 | 0 | 本次没有发现这个阻碍。仍需核实其他约束、备份和隔离演练。 |
| 0900 已按原摘要登记 | 3 | 任意 | 该步骤已执行，不重跑。其余迁移和历史完整性另验。 |
| 其他组合，包括只见 1 或 2 列 | 任意 | 任意 | **停止**。核对结构漂移、角色可见性及历史来源。 |

[0900](../../../packages/db/migrations/0900_i3_audit_log.sql) 新增的员工和理由列默认读取迁移会话，不会从旧行还原原始身份与理由。`audit_log_staff_shape` 要求两列非空且员工与操作者一致；后续编号的迁移不能提前解决这一步。不得改旧迁移、跳过约束、代填员工或理由、删除历史或手调登记。遵守 [I3-03/04](../../spec/modules/I3-审计日志.md) 只增不改、保留不少于 24 个月的要求。

## 受阻与恢复验证

1. 保留当前库、原始备份与不可改审计证据。若已经失败，先核对只读登记、版本及失败点。[迁移器](../../../packages/db/src/migrations.ts)按文件提交；0900 因约束回滚不等于先前文件也回滚。提交结果不明时不要重跑。服务栈重启会自动迁移，不能只切回旧程序或改发布标记。
2. 由总控与数据所有者审批恢复范围、备份标识、还原时点、目标隔离环境、停写窗口和失败处置。先在获准的独立隔离环境验证备份可恢复，不覆盖原库，不接外部服务。按 [I6-04](../../spec/modules/I6-可观测性-备份与安全工程.md) 核实恢复窗口与快照，以变更编号、目标版本和备份标识绑定恢复记录，记录耗时；检查备份时点之后的写入是否完整保留。
3. 对照同一时点独立留存的可信基准，在受控环境核对迁移前缀与摘要、审计记录数量与逐条一致性、操作归属、端点与策略标识及关联；缺失、改写或无法核实就停止。恢复演练成功不消除旧库兼容问题。只有兼容方案另获批准、隔离副本全量升级且复核通过，才交总控评估发布；真实发布仍需[同版本部署及迁移证据](J4-deploy-migration-proof.md)。

## 合成验收

从仓库根运行 `TEST_DB=pglite pnpm --filter @platform/migration-auditor exec vitest run tests/j4-staff-audit-upgrade-plan.test.ts`。[锁定验收](../../../packages/migration-auditor/tests/j4-staff-audit-upgrade-plan.test.ts)在三个新库仅应用 0001–0006，再执行上面的原始查询，比较全量迁移前后的登记、员工、审计与关联：

- 没有业务记录、只有员工账号两组：均为 0 条员工审计，升级至目标全集，三列由 0 变为 3。
- 正常运营仓储登记合成端点与策略：两条员工审计；故意在这个一次性库中继续，0900 因 `23514` 拒绝，登记保留到 0820，三列仍为 0，两条审计及关联不变。所有者未切角色时查询不返回判定行。

这些结果只覆盖合成库，不代表实际保留库、恢复演练或部署成功。
