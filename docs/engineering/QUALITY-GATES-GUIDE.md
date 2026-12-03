# 九层测试金字塔与质量门禁指南（M-J3）

本指南对应规格 [J3 测试与质量门禁](../spec/modules/J3-测试与质量门禁.md)、统一门禁执行器 `tools/accept/run.mjs`、上线前九项检查脚本 `tools/accept/launch-check.mjs` 以及核验服务 `@platform/launch-readiness`（`createQualityGateMatrixService`）。

## 1. 九层测试金字塔（J3 矩阵）

| 层次标识 | 检验对象 | 持续集成触发时机 | 仓库样板入口 |
| --- | --- | --- | --- |
| `TYPE_AND_STATIC` | TypeScript 严格模式、Biome、依赖漏洞、许可证与密钥扫描 | 每次提交 | `tools/accept/tests/*.test.mjs`（门禁脚本自身的 node --test 测试；`pnpm accept` 执行实际检查） |
| `UNIT` | 路由函数、七道闸门、金额/Schema 校验器、状态机 | 每次提交 | `packages/core/tests`、`packages/guards/tests` |
| `DATABASE` | 全量迁移约束、`FORCE RLS`、触发器与只增不改守卫 | 每次提交 | `packages/db/tests`、`packages/oss-governance/tests/m-j5-db-governance.test.ts` |
| `INTEGRATION` | RPC 接口角色鉴权、18 个外部系统进程内 builtin/sandbox 适配器契约 | 每个合并请求 | `packages/api-server/tests`、`packages/adapters/tests` |
| `E2E_CHAINS` | CH-1..CH-7 七条核心业务主链路闭环 | 每个合并请求 | `packages/orchestration/tests`、`runCheck02SevenMainChains` |
| `VISUAL_REGRESSION` | 静态区块 × 内置行业主题 HTML/CSS 令牌与语义结构快照对比 | 改动区块或主题时 | `verifyVisualBlockThemeMatrix`（`@platform/launch-readiness`） |
| `MODEL_EVAL` | H3 黄金评测集与离线质量门槛回归 | 改动提示词或每周定时 | `packages/ai-gateway/tests` |
| `ATTACK_CORPUS` | >=90 例提示注入、跨租户越权、恶意 PE/脚本 SVG 上传拦截 | 每个合并请求 | `packages/guards/tests`、`packages/growth-ops/tests/m-i6-security-observability.test.ts` |
| `PERFORMANCE_BUDGET` | 示例买家站 HTML 体积与 CWV 预算、核心接口响应耗时预算 | 每日及发布前 | `verifyPerformanceBudgets`、`packages/perf-and-chaos/tests` |

## 2. 六十模块验收对账与跨系统隔离

1. **60 个模块验收对账**：`auditSixtyModulesAcceptanceCoverage()` 扫描 `docs/spec/modules/*.md` 全部规格文档。模块算覆盖，当且仅当映射的测试文件存在、非空、摘要与 `.eng/test-locks/*.json` 里登记的 SHA-256 一致，并且这些文件引用了规格“验收”栏的全部条目（`<模块>-AC<n>`），或直接出现“本轮要做的功能点”表里的全部编号。未覆盖的模块带 `uncoveredReason`；真实仓库上覆盖数低于 60 是如实结果，不是门禁故障。
2. **数据库行级安全与九个系统的进程内适配器隔离**：`verifyCrossTenantAcrossDbAndNineOssSystems()` 在调用方给的引擎上（云端会话为 PGlite，结果带 `engine` 字段，未在真库验证）验证业务表 `FORCE RLS` 的读、越租户写入（目标租户无既有行，避免主键冲突误判）、越租户更新，以及 `logto`、`litellm`、`lago`、`novu`、`chatwoot`、`trigger-dev`、`umami`、`langfuse`、`hyperswitch` 九个系统对应的进程内 builtin/sandbox 适配器的租户映射隔离与单租户级联删除零误伤。结果的 `ossImplKinds` 列出每个系统的实现类型；当前没有任何一个是 `live`，即未接入外部开源系统实例。
3. **上线前九项检查一键执行**：运行 `pnpm launch:check`（或 `node tools/accept/launch-check.mjs --json`）即可一键输出结构化 JSON 与 Markdown 实测报告。

## 视觉回归基线（FIX-M-J3）

- 区块 × 主题的 18 个组合各渲染一次，把 HTML 与 CSS 文本的 SHA-256 和入库基线 `packages/launch-readiness/visual-baseline/block-theme-digests.json` 逐键比对；任何一个组合不一致，`verifyVisualBlockThemeMatrix` 就不通过，`@platform/launch-readiness` 的测试变红。
- 这是标记与样式文本的快照，不是像素截图：能抓到主题 CSS 的任何改动，以及 hero、factory_stats、inquiry_form 这三种区块的标记改动；其余区块的标记改动和只由浏览器渲染差异引起的变化都抓不到。像素级截图对比尚未实现。
- 有意改了主题或区块样式（`apps/renderer`）后，运行 `pnpm --filter @platform/launch-readiness run visual:update` 重新生成基线，随改动一起提交，并在 PR 里说明改了哪些组合。
