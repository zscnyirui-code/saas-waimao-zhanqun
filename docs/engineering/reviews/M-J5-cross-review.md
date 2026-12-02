# 交叉评审报告：M-J5 · 开源组件选用与治理真库编排

- 任务编号：`M-J5`
- 实现作者（actor）：`gemini`
- 评审作者（actor）：`claude`
- 评审结论：`CHANGES_REQUESTED`（1 条高级、5 条中级、2 条低级发现）

评审范围：提交 `838aac2`（CP-000228）新增的 `packages/oss-governance/src/db-governance.ts` 与 `tests/m-j5-db-governance.test.ts`；迁移 `0145_j5_oss_tenancy.sql`（`2fcd4c8`）只作对照。评审时 HEAD `becf588`，证据 TR-000146。反例在仓库副本里用探针测试复现（7/7 跑完），未改项目文件。以下行号无前缀者均指 `db-governance.ts`。

## 1. 租户隔离

- 不通过。三张表均开 FORCE RLS（实测 `relforcerowsecurity=true`），`provision_run` 与 `ext_tenant_map` 带 tenant_id 与组合外键，商户会话读写被拒（测试 567-600 行）。
- 但 `asSystem` 以 app_platform 身份运行、可见全部租户（探针在租户甲会话里读到甲、乙各 9 行），隔离全靠代码 WHERE 条件；而 621-624、749-752、922-927 行按 `request_id + system` 查已有执行记录，不限定租户和动作，导致发现 1。服务层没有跨租户读取测试。

## 2. 权限矩阵

- 通过。商户角色无权限；平台角色删不掉、改不了已成功的执行记录（测试 603-607 行）。规格不要求员工角色细分。

## 3. 幂等性

- 部分通过。开户失败可只重试失败那一步（测试 328-394 行）；对账不可重试（发现 2）。

## 4. 错误处理

- 不通过。`try` 块里一条 SQL 出错会中止整个事务，`catch` 里的后续 SQL 报 “current transaction is aborted”（发现 5）；对账无 `try`，一个系统出错全部回滚（发现 2）。

## 5. 敏感数据

- 基本通过。审计 metadata 无个人信息；`last_error` 原样保存适配器报错文本（682 行），低风险。

## 6. 规格逐条对照

- 基本达标：J5-01（清单字段约束、CycloneDX SBOM）、J5-02、J5-03、J5-04（只检查声明，构建时并未真正排除 enterprise 目录）、J5-07（只测模型密钥）、J5-12、J5-13、J5-14。
- 部分达标：J5-05（摘要锁定已测，14 天冷静期种子数据写死）、J5-06（只检查声明，无运行时出网限制）、J5-08（开户、停用、恢复、对账都有，缺每系统一组跨租户测试）、J5-09（只做了删除）、J5-10（只有统一备份标记，无恢复演练）、J5-11（只有退出方案字段）、J5-15（字段齐全，数据是假的）。
- 指纹：`locks-m-j5-tests.json`、`locks-oss-governance-tests.json` 均校验通过。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 高 | `db-governance.ts:621-639,749-761,922-937` | 查已有执行记录不带 `tenant_id` 与 `action`，见 SUCCEEDED 即跳过。实测：用租户甲开户的 requestId 删除租户乙，返回 completed=true，9 份“删除凭证”是甲的外部编号，乙的数据与映射仍为 ACTIVE；停用复用开户 requestId 也在未停用时返回成功。迁移触发器“一个请求只属于一个租户、一个动作”的约束因代码提前短路而不起作用。 | 实测 | 待修复 |
| 中 | `db-governance.ts:834-845` | 对账用同一 requestId 重试撞 `provision_run_request_id_system_key` 唯一约束；任一适配器抛错整个事务回滚、留下 0 条记录，不满足“可重试”；只得出 MATCH/MISSING，不比较外部编号，永不出现 MISMATCH | 实测 | 待修复 |
| 中 | `db-governance.ts:901-913,991` | 删除只遍历已有映射；无映射的租户（开户失败但外部已部分建好）也返回 completed=true、deletedSystems 为空；删除后不调用 `hasAnyTenantData` 复核，不符合“每个系统里都查不到” | 空映射实测；部分建好为推理 | 待修复 |
| 中 | `db-governance.ts:416-417,439-441`；`audit.ts:63-77` | 种子数据对 9 个系统写死发布时间、锁定时间、最近提交与星数，不来自 `selfhosted-stack.json` 或实际查询，“满 14 天”约束必然通过，J5-15 选型记录成假数据；stack.json 的 `releaseAgeDays`、`hasUnpatchedHighCve` 为手填，审计只信声明 | 读代码 | 待修复 |
| 中 | `infra/selfhosted/docker-compose.selfhosted.yml:43,243`；`compose.ts:40` | J5-06 出网白名单只是环境变量 `EGRESS_ALLOWLIST`，无组件读取；出网服务挂在不受限的 `selfhosted_egress` 网络，模型网关可访问任意域名；审计只拦通配符（与 FRZ-07 范围重叠） | 读代码 + grep | 待修复 |
| 中 | `db-governance.ts:15` | J5-09 导出（EXPORT）与按保留期清理（PURGE）编排未实现，只在类型里出现，但 J5-09 已标 implemented | grep | 待修复 |
| 低 | `db-governance.ts:668-674` | 映射插入冲突只针对一个唯一索引；`ext_tenant_map_external_uq` 冲突时 catch 里的 UPDATE 报事务已中止 | 实测（删除后再开户） | 建议 |
| 低 | `tools/accept/license-gate.mjs:229-235` | `infra/components.json` 不存在，读取失败静默返回空列表，CI 许可闸门实际未检查 9 个自托管系统（非 Gemini 代码） | 读代码 + 文件确认 | 建议 |

修复建议：执行记录查询加 `tenant_id` 与 `action`，或 requestId 归属不一致时报错并补反例测试；对账改为每系统独立保存点、可重试并比较外部编号；删除后按系统复核 `hasAnyTenantData`；选型种子数据改从清单与真实查询生成；出网白名单落到网络层；实现 J5-09 导出与清理或把 req 改回未实现。

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-m-j5-tests.json`、`… locks-oss-governance-tests.json`（均 ok）
- `pnpm --filter @platform/oss-governance run test`（3 个文件 37/37 通过；TR-000146 时为 31 项，多出 6 项为后续 FRZ-07 测试）
- `tsc --noEmit`（通过）
- 反例复现：仓库副本中的探针测试 7/7
- 评审报告结构：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/M-J5-cross-review.md`
