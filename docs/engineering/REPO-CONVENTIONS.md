# 仓库与工程规范（M-J1 · J1 对齐说明）

- 对应模块：[J1 仓库与工程规范](../spec/modules/J1-仓库与工程规范.md) · 冻结依赖：`FRZ-01`（已完成）
- 共用原则：[共用规范第 3 节](../spec/00-共用规范.md#3-工程规范) · [项目长期规则](../../CLAUDE.md) · [技术架构](../ARCHITECTURE.md)

---

## 1. 单仓布局与已落地目录

`pnpm-workspace.yaml` 纳入 `apps/*`、`packages/*`、`evals/*`（详见 [ARCHITECTURE.md](../ARCHITECTURE.md#3-单仓结构与现状)）：

| 类别 | 当前已存在目录 | 后续随 FRZ-06 / FRZ-07 / FRZ-09 及业务模块补建 |
|---|---|---|
| 应用（`apps/*`） | `apps/admin` | `apps/www`、`apps/ops`、`apps/storefront-worker`、`apps/renderer`、`apps/parser` |
| 核心包（`packages/*`） | `packages/core`、`packages/db`、`packages/sitespec`、`packages/i18n` | `packages/blocks`、`packages/ai-gateway`、`packages/workflows`、`packages/guards`、`packages/adapters`、`packages/tenancy`、`packages/industry-packs` |
| 工程与规格 | `docs/spec`、`docs/ADR`、`docs/engineering`、`tools/eng`、`tools/accept`、`tools/dev`、`tools/workflows` | `infra/`（FRZ-07）、`evals/`（M-H3） |

## 2. 仓库硬约束

1. **TypeScript 严格配置**：统一继承根目录 [tsconfig.base.json](../../tsconfig.base.json)（`strict: true`、`noUncheckedIndexedAccess: true`、`noImplicitOverride: true`、`verbatimModuleSyntax: true`、`isolatedModules: true`、`noEmit: true`）；包间直接引用 `.ts` 源码、不设编译产物中转。
2. **代码规范与质量门禁**：全仓遵循 [biome.json](../../biome.json)；每个包必须配置 `typecheck` 或 `test` 脚本（由 `tools/accept/run.mjs` 的 `workspace:scripts` 强制检查）；密钥、开源许可、相对链接、Workflow 确定性与工程状态校验随 `pnpm accept` 自动执行。
3. **模块调用边界**：
   - 模块之间只经 `@platform/core` 导出的接口调用，禁止业务包之间跨包直接耦合或绕过 `@platform/core`；
   - `@platform/core` 保持纯粹领域内核，不反向依赖 `@platform/db` 或具体应用；
   - 外部系统一律经 `packages/adapters`（待 FRZ-06）；对外副作用一律经工作流并带幂等键；
   - 所有业务新表必须带 `tenant_id`、强制 RLS、组合外键并接受 `packages/db/tests/invariants.test.ts` 检查。

## 3. 本机 CI 与远程合并队列现状

- **本机已落地**：`pnpm typecheck`（Turborepo 跨包类型检查）、`pnpm lint`（Biome 检查）与 `pnpm accept`（20 项必过步骤统一门禁）在本机全部可运行并通过，由自动化测试 [m-j1-repo-spec.test.mjs](../../tools/eng/tests/m-j1-repo-spec.test.mjs) 守卫仓库规范。
- **待远端托管平台补齐**：J1 完成定义中“合并队列生效；每个合并请求有一套预览环境”依赖远程仓库与云端 CI/Preview 环境；当前项目仅使用本地 Git 仓库，该项在开通代码托管平台后接入。
