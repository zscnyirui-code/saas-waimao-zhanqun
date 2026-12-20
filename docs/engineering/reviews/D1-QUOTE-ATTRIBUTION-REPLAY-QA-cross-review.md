# 交叉评审报告：XR-D1-QUOTE-ATTRIBUTION-REPLAY-QA · 单品询价重放保留首次数量与来源独立验收

- 评审任务：`XR-D1-QUOTE-ATTRIBUTION-REPLAY-QA`
- 任务编号：`D1-QUOTE-ATTRIBUTION-REPLAY-QA`（Wave 4 Track-6 P1 QA，PR #882，合并提交 `29212e9f`，实现分支 `agent/dot1-d1-quote-attribution-replay-qa`）
- 实现作者（actor）：`codex-dot1`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、异体工位（`gemini:agy4`，工作分支 `agent/xr-d1-quote-attribution-replay-qa`）执行，逐行核查 PR #882（`29212e9f` / `b3361e6b`）新增的锁定验收用例并在本地实测回归：

1. `packages/local-server/tests/d1-quote-attribution-replay-qa.test.ts`（`+117` 行）：端到端本地集群（Worker `/_api/inquiry` → CRM → 商户 RPC `inquiries.list`）交错重放验收测试；
2. `.eng/test-locks/D1-QUOTE-ATTRIBUTION-REPLAY-QA-tests.json`：独立测试锁清单（SHA-256 指纹核验通过）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：测试在独立 `createLocalPlatformCluster` 合成商户与专属 `session` Bearer 令牌内运行，通过 `vi.stubGlobal('fetch', external)` 阻断一切外部网络请求，并校验邮件适配器处于沙盒模式（`adapters.mail.sandbox === true`）且按租户收件箱隔离。
- [x] **权限矩阵**：通过商户认证令牌调用 `POST https://admin.platform.local/api/rpc/inquiries.list` 读取本租户询盘，买家端仅通过公开站点 `POST /_api/inquiry` 提交。
- [x] **幂等性**：完整验证两名买家（`amy` / `ben`）在交错重放相同 `idempotencyKey` 且携带相反数量与归因参数（`requestedQuantity`、`utmSource`、`landingPath`、`sourceSocialPostId`）时，返回 `200` + `deduplicated: true` + 原 `inquiryId`，不覆盖首次数量与来源，不增加 `mergedSubmissionCount`，也不触发重复邮件（`sendMail` 严格 2 次）。
- [x] **错误处理**：`afterEach` 完整清理 `vi.restoreAllMocks()` / `vi.unstubAllGlobals()` / `vi.unstubAllEnvs()`，防止测试间状态泄漏；外部请求一旦发生即抛错 fail-closed。
- [x] **敏感数据**：全程使用 `.example.test` 合成邮箱与 RFC 5737 测试网段 IP（`192.0.2.70`、`198.51.100.29`），无真实凭据或 PII，密钥扫描 0 命中。
- [x] **规格逐条对照**：精准覆盖 D1-05/06/10 幂等重放与首次归因锁定要求；锁单指纹、Vitest 用例与 `@platform/local-server` 类型检查全绿。

## 三、发现清单

未发现任何高危（High）或中危（Medium）缺陷；记录 1 项低危观察：

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低（观察 O-01） | `packages/local-server/tests/d1-quote-attribution-replay-qa.test.ts:1-2` | 测试文件头已清晰标注边界：仅覆盖内存态本地集群与商户 RPC，未覆盖真实 PostgreSQL 持久化层；真实 PG 回归由独立 `*-pg.test.ts` 套件承担。 | 读代码核验 | 非阻塞（边界声明透明准确） |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/D1-QUOTE-ATTRIBUTION-REPLAY-QA-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定测试实测：`pnpm --filter @platform/local-server exec vitest run tests/d1-quote-attribution-replay-qa.test.ts` → `1 passed (1)`，`1 passed (1)`
- 类型检查：`pnpm --filter @platform/local-server typecheck` → `tsc -p tsconfig.json` 零错误通过
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/D1-QUOTE-ATTRIBUTION-REPLAY-QA-cross-review.md` → `ok: true`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `0 处疑似密钥`
