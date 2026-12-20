# 独立交叉评审报告：OPS-KYB-PROCESSING-API-WIRE

- **评审任务 ID**：`XR-OPS-KYB-PROCESSING-API-WIRE`
- **原任务 ID**：`OPS-KYB-PROCESSING-API-WIRE`（PR #1578，合并提交 `16840fce0cb0a40e88310163fa72b1097a8ca59f`，锁测清单 `.eng/test-locks/ops-kyb-processing-api-wire-tests.json`）
- **实现作者（actor）**：`gemini-swarm`
- **评审作者（actor）**：`gemini-agy6`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 评审范围

- `apps/ops/src/server/ops-kyb-processing-api.ts`
- `apps/ops/src/app/api/ops/kyb/cases/route.ts`
- `apps/ops/src/app/api/ops/kyb/cases/[caseId]/decision/route.ts`
- `apps/ops/src/app/api/ops/kyb/actions/[staffActionId]/finalize/route.ts`
- `apps/ops/src/app/api/ops/compliance-registry/route.ts`
- `apps/ops/tests/ops-kyb-processing-api-wire.test.ts`
- `.eng/test-locks/ops-kyb-processing-api-wire-tests.json`

## 2. 核验命令实测记录

1. `node tools/eng/collab.mjs verify-tests .eng/test-locks/ops-kyb-processing-api-wire-tests.json`
   - 结果：`ok: true, checked: 1, mismatches: []`（退出码 `0`）
2. `(cd apps/ops && ../../node_modules/.bin/vitest run tests/ops-kyb-processing-api-wire.test.ts && ../../node_modules/.bin/tsc -p tsconfig.json --noEmit)`
   - vitest：`1 passed (1)`，`3 passed (3)`（全迁移隔离库 PGlite 实测耗时 4.72s，退出码 `0`）
   - tsc：`tsconfig.json --noEmit` 零报错（退出码 `0`）
3. `node tools/eng/collab.mjs verify-review docs/engineering/reviews/OPS-KYB-PROCESSING-API-WIRE-cross-review.md`
   - 结果：通过（`APPROVED`）
4. `node tools/accept/secret-scan.mjs`
   - 结果：零命中通过

## 3. J2-04 六维清单

### 租户隔离
- 平台运营台（`apps/ops`）通过 `assertOpsDbEntry(db)` 强制绑定 `DB_ENTRY=ops`（`app_platform` 受控入口），所有跨租户企业验证案件（`kyb_case`）查询与复核写入均包裹在带明确审计原因（`reason`）的 `db.asPlatform({ staffId, reason }, ...)` 事务上下文中，每个案件视图均显式携带小写规范化 `tenantId`，杜绝无审计上下文的跨租户裸查。

### 权限矩阵
- 四个路由入口全量接入 `requireOpsApiStaff` / `requireOpsJsonMutation`（校验平台员工会话、同源 CSRF 保护与 JSON 载荷边界），并在进入仓储前及库内双重执行 `KYB_CASE_DECISION_READ_ROLES`、`KYB_CASE_DECISION_WRITE_ROLES`、`PROCESSING_ACTIVITY_READ_ROLES`、`PROCESSING_ACTIVITY_WRITE_ROLES` 角色白名单守卫（如 `SUPPORT` / `FINANCE` 越权写操作直接 `403 forbidden`）。
- 高危企业验证判定严格执行双人复核（`finalizeHighRiskKybDecisionInDb`），第一人提案与第二人终审分离且在真库层拦截同人自审。

### 幂等性
- `POST /api/ops/kyb/cases/[caseId]/decision` 与 `POST /api/ops/compliance-registry` 均要求传入 `idempotencyKey`；同时 KYB 初审与第二人复核强制校验 `expectedVersion` 乐观锁版本号，同键重放幂等返回，并发版本漂移时返回 `409 conflict` 并附带最新脱敏快照与 `latestVersion`。

### 错误处理
- `GET /api/ops/kyb/cases` 对 `limit`（`1..200` 整数）与 `status`（5 种合法枚举状态）执行严格校验，非法输入立即返回 `400 invalid_input`。
- `POST /api/ops/compliance-registry` 将 `effective_from_before_previous` 精确映射为 `409 conflict`（附 `previousVersion` / `previousEffectiveFromIso`），未知子处理者代码等校验错误映射为 `422 validation_failed`（附 `unknownCodes`），其余底层异常统一经 `mapOpsRouteError` 安全脱敏转换。

### 敏感数据
- 严格遵守 R-044..R-048 企业注册号脱敏规则：`redactOpsKybCaseSnapshot` 通过 `maskRegistrationNumber` 将 `registrationNo` 统一转换为 `registrationNoMasked`（长度 `<= 4` 掩码为 `****`，其余仅保留末 4 位 `****XXXX`），列表、单件读取、正常提交响应与 `409` 冲突回传的 `latestCase` 四处出口均无任何明文企业注册号泄漏；`secret-scan.mjs` 扫描零命中。

### 规格逐条对照
- **I1 / A4 企业验证乐观锁与双人复核 API**：完整打通 `1016_ops_kyb_case_version.sql` 仓储至 Next.js App Router `/api/ops/kyb/*` 三条端点，支持乐观锁版本校验、`409` 冲突恢复与高危操作双人终审。
- **I1 / C10 O30 数据处理活动与 O46 合规数据地图 API**：完整打通 `1017_ops_processing_activity.sql` 追加式版本登记与按国家过滤的数据地图只读聚合视图 `/api/ops/compliance-registry`（`GET` + `POST 201`）。

## 4. 发现清单表

| 编号 | 级别 | 位置 | 描述 | 状态 |
| --- | --- | --- | --- | --- |
| OBS-1 | Info（非阻塞） | `apps/ops/src/app/api/ops/kyb/cases/route.ts` (L16–27) | 当前列表按 `updated_at DESC, id ASC` 支持 `LIMIT 1..200` 与 `status` / `caseId` 过滤；若后续案件规模增长至数千条以上，可增加基于 `(updated_at, id)` 的游标分页参数。 | 后续演进建议 |

## 5. 结论

经独立逐行源码审阅与全迁移 PGlite 门禁实测，`OPS-KYB-PROCESSING-API-WIRE`（PR #1578）在 `DB_ENTRY=ops` 平台角色隔离、员工权限矩阵、乐观锁与双人复核幂等性以及企业注册号全出口脱敏上均符合 V4.4 规格与裁定要求，未发现阻塞性缺陷，评审结论为 `APPROVED`。
