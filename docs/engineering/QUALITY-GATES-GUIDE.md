# 九层测试金字塔与质量门禁指南（M-J3）

本指南对应规格 [J3 测试与质量门禁](../spec/modules/J3-测试与质量门禁.md)、统一门禁执行器 `tools/accept/run.mjs`、上线前九项检查脚本 `tools/accept/launch-check.mjs` 以及核验服务 `@platform/launch-readiness`（`createQualityGateMatrixService`）。

## 1. 九层测试金字塔（J3 矩阵）

| 层次标识 | 检验对象 | 持续集成触发时机 | 仓库样板入口 |
| --- | --- | --- | --- |
| `TYPE_AND_STATIC` | TypeScript 严格模式、Biome、依赖漏洞、许可证与密钥扫描 | 每次提交 | `pnpm accept`（`typecheck:*`, `lint`, `gate:license`, `gate:secrets`） |
| `UNIT` | 路由函数、七道闸门、金额/Schema 校验器、状态机 | 每次提交 | `packages/core/tests`、`packages/guards/tests` |
| `DATABASE` | 全量 72 份迁移约束、`FORCE RLS`、触发器与只增不改守卫 | 每次提交 | `packages/db/tests`、`packages/oss-governance/tests/m-j5-db-governance.test.ts` |
| `INTEGRATION` | RPC 接口角色鉴权、18 个外部系统 builtin/sandbox 适配器契约 | 每个合并请求 | `packages/api-server/tests`、`packages/adapters/tests` |
| `E2E_CHAINS` | CH-1..CH-7 七条核心业务主链路闭环 | 每个合并请求 | `packages/orchestration/tests`、`runCheck02SevenMainChains` |
| `VISUAL_REGRESSION` | 静态区块 × 内置行业主题 HTML/CSS 令牌与语义结构快照对比 | 改动区块或主题时 | `verifyVisualBlockThemeMatrix`（`@platform/launch-readiness`） |
| `MODEL_EVAL` | H3 黄金评测集与离线质量门槛回归 | 改动提示词或每周定时 | `packages/ai-gateway/tests` |
| `ATTACK_CORPUS` | >=90 例提示注入、跨租户越权、恶意 PE/脚本 SVG 上传拦截 | 每个合并请求 | `packages/guards/tests`、`packages/growth-ops/tests/m-i6-security-observability.test.ts` |
| `PERFORMANCE_BUDGET` | 示例买家站 HTML 体积与 CWV 预算、核心接口响应耗时预算 | 每日及发布前 | `verifyPerformanceBudgets`、`packages/perf-and-chaos/tests` |

## 2. 六十模块验收对账与跨系统隔离

1. **60 个模块验收对账**：`auditSixtyModulesAcceptanceCoverage()` 自动扫描 `docs/spec/modules/*.md` 全部 60 份规格模块文档，逐一核查工作区对应验收测试套件与 `.eng/test-locks/*.json` SHA-256 锁定覆盖。
2. **自建真库 + 九大开源系统跨租户隔离**：`verifyCrossTenantAcrossDbAndNineOssSystems()` 在全量 72 份迁移 PostgreSQL 真库上同步验证业务表 `FORCE RLS` 物理拦截与 `logto`、`litellm`、`lago`、`novu`、`chatwoot`、`trigger-dev`、`umami`、`langfuse`、`hyperswitch` 九个系统的租户映射隔离及单租户级联删除零误伤。
3. **上线前九项检查一键执行**：运行 `pnpm launch:check`（或 `node tools/accept/launch-check.mjs --json`）即可一键输出结构化 JSON 与 Markdown 实测报告。
