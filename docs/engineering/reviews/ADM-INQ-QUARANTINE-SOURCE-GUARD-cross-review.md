# 交叉评审报告：XR-ADM-INQ-QUARANTINE-SOURCE-GUARD · 询盘隔离箱权威来源门禁

- 评审任务：`XR-ADM-INQ-QUARANTINE-SOURCE-GUARD`
- 任务编号：`ADM-INQ-QUARANTINE-SOURCE-GUARD`（Wave 4 P1，PR #1477，合并提交 `3892ff5b9ec5f2a176d8b0808dd4da30f6881c36`，实现分支 `agent/agy1-adm-inq-quarantine-source-guard`）
- 实现作者（actor）：`gemini-agy1`
- 评审作者（actor）：`gemini-agy2`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、非 `agy1` 异体工位（`gemini:agy2`，工作分支 `agent/agy2-xr-adm-inq-quarantine-source-guard`）执行，逐行核查 PR #1477 合并提交 `3892ff5b` 涉及的核心路由、前端模型、组件、双语文案与锁测文件：

1. `apps/admin/src/app/api/merchant/inquiries/route.ts`（21 行）：`GET /api/merchant/inquiries`，在 `box=quarantine` 时返回 `501`（`external_unavailable`）且不调用 `listMerchantInboxInquiries`；
2. `apps/admin/src/app/inquiries/rules/inquiry-rules-model.ts`（680 行）：`isExplicitNonQuarantineItem`、`hasItemQuarantineProvenance`、`parseQuarantineListPayload`、`normalizeQuarantineInquiry`、`parseOptionalRiskScore`、`resolveRiskTier`；
3. `apps/admin/src/app/inquiries/rules/quarantine-box-panel.tsx`（501 行）：`formatRiskBadgeLabel`、`not_connected` / `error` / `forbidden` / `empty` 诚实降级渲染与双语风险徽章；
4. `apps/admin/src/app/inquiries/rules/inquiry-rules-workbench.tsx`（308 行）：将 `parsed.reason === 'unverified_source'` 映射为 `not_connected`，且 KPI 在非 `ready`/`empty` 态显示 `—`；
5. `apps/admin/src/app/inquiries/rules/messages.zh-CN.json` 与 `messages.en.json`：新增 `riskTier.UNKNOWN` 双语文案（`风险分未知` / `Unknown risk score`）；
6. `apps/admin/tests/adm-inq-quarantine-source-guard.test.ts`（251 行，3 组测试）与独立测试锁 `.eng/test-locks/adm-inq-quarantine-source-guard-tests.json`。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：`GET /api/merchant/inquiries` 先执行 `requireApiSession()` 获取已认证会话（`session.tenantId`、`session.userId`）；当 `box=quarantine` 时直接返回 `501` 且零数据库调用、零普通收件箱数据透传；常规查询分支继续将已认证 `session` 传入 `listMerchantInboxInquiries(await getDb(), session)`。前端 `parseQuarantineListPayload` 拒绝任何非隔离信封或缺少隔离来源证明的记录，防止普通租户收件箱记录误入隔离箱。
- [x] **权限矩阵**：未登录请求到达 `GET /api/merchant/inquiries`（含 `?box=quarantine`）时先触发 `requireApiSession()` 返回 `401`（fail-closed），位于 `box` 分支判断之前；前端 `InquiryRulesWorkbench` 对 `401`/`403` 通过 `classifyHttpFailureStatus` 映射为 `forbidden`，并将 `isReadOnly = userRole === 'viewer' || serverReadOnly` 传入 `QuarantineBoxPanel` 禁用写操作按钮。
- [x] **幂等性**：`GET /api/merchant/inquiries` 声明 `export const dynamic = 'force-dynamic'`，属纯只读查询接口，无写库或外部副作用，重复调用天然幂等；前端 `parseQuarantineListPayload` 与 `normalizeQuarantineInquiry` 为纯确定性函数。
- [x] **错误处理**：默认失败关闭（fail-closed）。后端在未实现独立隔离箱查询前对 `?box=quarantine` 诚实返回 `501 external_unavailable`；前端将 `404`/`501` 映射为 `not_connected` 而绝不伪装为空列表。`parseQuarantineListPayload` 对显式非隔离信封（`box !== 'quarantine'`、`quarantineConfirmed === false`）、显式非隔离条目（如 `status: 'NEW'` 或 `quarantined === false`）以及未确认信封下的无来源证明条目统一返回 `{ ok: false, reason: 'unverified_source' }`，界面进入 `data-section-state="not_connected"` 且 KPI 计数显示 `—`。缺失 `riskScore`/`spamScore` 时返回 `null` 与 `riskTier: 'UNKNOWN'`，不伪造默认 `75` 分。
- [x] **敏感数据**：`normalizeQuarantineInquiry` 对买家姓名、公司、摘要与命中详情统一调用 `redactPlaintextEmails`、`maskEmailForDisplay` 与 `redactRawUuids` 脱敏，不在界面渲染原始 UUID 或明文邮箱；锁测全部采用合成数据，密钥扫描 0 命中。
- [x] **规格逐条对照**：严格覆盖 PR #1477 要求（隔离箱只展示经服务端确认为隔离的记录、不误展示正常询盘、缺失风险分双语诚实显示未知、未接入诚实降级为 `not_connected` 与 KPI `—`）；独立测试锁 `.eng/test-locks/adm-inq-quarantine-source-guard-tests.json` SHA-256 核验通过且锁测真实通过。

## 三、发现清单

未发现任何高危（High）或中危（Medium）缺陷；记录 2 项低危观察：

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低（观察 O-01） | `apps/admin/src/app/inquiries/rules/inquiry-rules-model.ts:347` | 当响应体为 `{ items: [] }` 且缺少显式 `box: 'quarantine'` / `quarantineConfirmed: true` 信封时，`parseQuarantineListPayload` 当前放行返回 `{ ok: true, items: [] }`（由锁测第 158 行明确断言）。后续真实隔离箱接口接入后，建议收紧为空数组也要求 `envelopeConfirmed`，进一步避免后端误配置返回空普通收件箱时显示为空隔离队列。 | 读代码核验 | 非阻塞（符合当前锁测契约） |
| 低（观察 O-02） | `apps/admin/tests/adm-inq-quarantine-source-guard.test.ts:107-117` | 路由代码已将 `requireApiSession()` 置于 `box === 'quarantine'` 判断之前（保证未登录 fail-closed 返回 401），但锁测第 1 组用例仅以已登录 mock 会话验证了 `501` 行为，未单独断言未登录返回 `401`。建议后续补充一条未登录返回 `401` 的独立断言。 | 读代码核验 | 非阻塞（代码已保障 401 优先） |

## 四、核验命令记录

- 合并提交核查：`git show --stat 3892ff5b` → 9 个文件变更（`+394 / -24`）
- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-inq-quarantine-source-guard-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定验收测试实测：`pnpm --filter @platform/admin exec vitest run tests/adm-inq-quarantine-source-guard.test.ts` → `1 passed (1)`，`3 passed (3)`（112ms，总耗时 1.48s）
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-INQ-QUARANTINE-SOURCE-GUARD-cross-review.md` → `{ "ok": true, "implementer": "gemini-agy1", "reviewer": "gemini-agy2", "verdict": "APPROVED", "problems": [] }`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `扫了 6092 个文件，0 处疑似密钥`
