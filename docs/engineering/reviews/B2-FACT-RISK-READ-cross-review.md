# 独立交叉评审报告：B2-FACT-RISK-READ

- **评审任务 ID**：`XR-B2-FACT-RISK-READ`
- **原任务 ID**：`B2-FACT-RISK-READ`（锁测清单 `.eng/test-locks/B2-FACT-RISK-READ-tests.json`）
- **实现作者**：`codex`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 `FactReader` 风险等级持久化读取与基线兼容实现及锁定验收测试：
- `packages/db-repositories/tests/b2-fact-risk-read.test.ts`
- `.eng/test-locks/B2-FACT-RISK-READ-tests.json`
- `packages/db-repositories/src/index.ts`（`factReaderForTenant`）

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/B2-FACT-RISK-READ-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/db-repositories exec vitest run tests/b2-fact-risk-read.test.ts` → `1 passed (1)`、`3 passed (3)`（6.96s）

## 2. 六维必查项核验

### 租户隔离
`factReaderForTenant(tenantA)` 严格限定按 `tenantA` 读取事实记录；`getMany([low, high, medium, foreign])` 过滤并排除他租户记录 `foreign`，`facts.has(foreign)` 为 `false`。

### 权限矩阵
`confirmedFor('COMPANY', null)` 严格仅返回经人工确认（`CONFIRMED`）的事实，自动排除未确认的 `HIGH` 风险草稿（`DRAFT`），防止未核实高风险声明泄漏到对外生成链路。

### 幂等性
`getMany` 与 `confirmedFor` 为纯只读仓储查询，在迁移后全量结构（`0001-0340`）与不含 `risk_level` 列的基线结构（`0001-0006`）上均可重复稳定执行。

### 错误处理
在仅含基线迁移 `0001-0006` 的数据库中不抛出缺列错误，优雅回退至属性键风险推断（普通属性 `MEDIUM`、`country_of_origin` 为 `HIGH`）。

### 敏感数据
查询结果仅返回结构化事实字段与状态/风险枚举，无敏感凭据或跨租户信息泄漏。

### 规格逐条对照
逐条核对 B2-04 尊重库内已存 `risk_level`（同键同值可独立存 `LOW`/`HIGH` 不被重写）、排除未确认高风险草稿及基线向下兼容三项要求，3 项锁定集成测试全部通过且锁测零篡改。结论 `APPROVED`。
