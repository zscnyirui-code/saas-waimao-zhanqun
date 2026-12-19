# 交叉评审报告：XR-D1-QUOTE-SCOPE-MERGE-QA · 补充询价合并成多款后移除单款数量标量独立验收

- 评审任务：`XR-D1-QUOTE-SCOPE-MERGE-QA`
- 任务编号：`D1-QUOTE-SCOPE-MERGE-QA`（Wave 4 Track-6 P1 QA，PR #885，合并提交 `e4a0fb60`，实现分支 `agent/dot1-d1-quote-scope-merge-qa`）
- 实现作者（actor）：`codex-dot1`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、异体工位（`gemini:agy4`，工作分支 `agent/xr-d1-quote-scope-merge-qa`）执行，逐行核查 PR #885（`e4a0fb60` / `5dbc58ad`）新增的锁定验收用例并在本地实测回归：

1. `packages/local-server/tests/d1-quote-scope-merge-qa.test.ts`（`+111` 行）：端到端本地集群四步补充询价合并验收测试；
2. `.eng/test-locks/D1-QUOTE-SCOPE-MERGE-QA-tests.json`：独立测试锁清单（SHA-256 指纹核验通过）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：测试在独立 `createLocalPlatformCluster` 合成商户与认证会话内运行，通过 `vi.stubGlobal('fetch', external)` 阻断全部外部网络请求并断言 `adapters.mail.sandbox === true`。
- [x] **权限矩阵**：买家端通过公开站点 `POST /_api/inquiry` 提交补充询价，商户端经认证 Bearer 令牌访问 `inquiries.list` RPC，权限边界清晰。
- [x] **幂等性**：4 次提交采用不同 `idempotencyKey`（`supplement-0..3`），每次均返回 `201` + `deduplicated: false` 并稳定合并至同一 `conversation`（`mergedSubmissionCount` 严格递增至 4，历史每条正文均仅出现一次）。
- [x] **错误处理**：`afterEach` 完整恢复所有 mock/stub/env，确保零测试间污染；未预期外部请求立即抛错 fail-closed。
- [x] **敏感数据**：使用 `.example.test` 合成邮箱与 RFC 5737 测试 IP（`192.0.2.43`、`198.51.100.32`），零真实凭据或 PII，密钥扫描 0 命中。
- [x] **规格逐条对照**：完整覆盖 D1-06/10 与 D2-07 四步状态迁移（同款更新 `18 -> 34` → 无选品补充保持 `34` → 第二款加入合并为 `[desk, clip]` 后移除标量 `requestedQuantity`，避免将单款数量误展示为整单数量）；锁单指纹、Vitest 用例与类型检查全绿。

## 三、发现清单

未发现任何高危（High）或中危（Medium）缺陷；记录 1 项低危观察：

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低（观察 O-01） | `packages/local-server/tests/d1-quote-scope-merge-qa.test.ts:1-2` | 测试文件头明确标注仅验证本地内存集群与商户 RPC，未穿透原生 PostgreSQL 数据库层；数据库持久化语义由独立 PG 锁测覆盖。 | 读代码核验 | 非阻塞（边界声明透明准确） |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/D1-QUOTE-SCOPE-MERGE-QA-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定测试实测：`pnpm --filter @platform/local-server exec vitest run tests/d1-quote-scope-merge-qa.test.ts` → `1 passed (1)`，`1 passed (1)`
- 类型检查：`pnpm --filter @platform/local-server typecheck` → `tsc -p tsconfig.json` 零错误通过
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/D1-QUOTE-SCOPE-MERGE-QA-cross-review.md` → `ok: true`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `0 处疑似密钥`
