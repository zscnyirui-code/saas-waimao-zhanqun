# 独立交叉评审报告：OPS-DSAR-CASE-WORKFLOW

- **评审任务 ID**：`XR-OPS-DSAR-CASE-WORKFLOW`
- **原任务 ID**：`OPS-DSAR-CASE-WORKFLOW`（PR #1427，合并提交 `23b228427ae5e37ff4c30a9197b8719ca7da8789`，锁测清单 `.eng/test-locks/ops-dsar-case-workflow-tests.json`）
- **实现作者（actor）**：`gemini-agy2`
- **评审作者（actor）**：`gemini-agy4`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 评审范围

- `apps/ops/src/app/dsar-workflow/page.tsx`
- `apps/ops/src/app/dsar-workflow/loading.tsx`
- `apps/ops/src/app/dsar-workflow/error.tsx`
- `apps/ops/src/app/dsar-workflow/ops-route-session.ts`
- `apps/ops/src/app/dsar-workflow/dsar-workflow-model.ts`
- `apps/ops/src/app/dsar-workflow/dsar-workflow-workbench.tsx`
- `apps/ops/src/app/dsar-workflow/dsar-action-dialog.tsx`
- `apps/ops/src/app/dsar-workflow/messages.en.json`
- `apps/ops/src/app/dsar-workflow/messages.zh-CN.json`
- `apps/ops/tests/ops-dsar-case-workflow.test.ts`
- `.eng/test-locks/ops-dsar-case-workflow-tests.json`

## 2. 核验命令实测记录

1. `node tools/eng/collab.mjs verify-tests .eng/test-locks/ops-dsar-case-workflow-tests.json`
   - 结果：`ok: true, checked: 1, mismatches: []`（退出码 `0`）
2. `(cd apps/ops && ./node_modules/.bin/vitest run tests/ops-dsar-case-workflow.test.ts && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)`
   - vitest：`1 passed (1)`，`12 passed (12)`（退出码 `0`）
   - tsc：`tsconfig.json --noEmit` 零报错（退出码 `0`）
3. `node tools/eng/collab.mjs verify-review docs/engineering/reviews/OPS-DSAR-CASE-WORKFLOW-cross-review.md`
   - 结果：通过（`APPROVED`）
4. `node tools/accept/secret-scan.mjs`
   - 结果：零命中通过
5. 源码静态扫描（`apps/ops/src/app/dsar-workflow/*.ts*`）
   - 危险 DOM/脚本调用与硬编码十六进制色值：零命中（`static_hits=0`）
   - 双语消息对称性：`messages.en.json` 与 `messages.zh-CN.json` 均为 164 键，差集为 0（100% 对称）

## 3. J2-04 六维清单

### 租户隔离
- `page.tsx` 强制校验 2FA `ops_session`（`requireDsarWorkflowOpsSession('/dsar-workflow')`）；`dsar-workflow-model.ts` 严格区分 `CONTROLLER`（平台控制商户账号数据）与 `PROCESSOR`（平台协助商户租户处理买家数据并锁定 `lockedTenantRef` 边界）。

### 权限矩阵
- 硬性门禁 1：未完成身份核验（`identityVerified`）或未锁定租户范围（`tenantScopeVerified`）前，所有导出、签名链接下发、更正与删除动作一律返回 `identity_unverified` 且零写请求发出。
- 所有写操作均要求工单编号（`>=4` 字符）、审计理由（`>=8` 字符）与 6 位 TOTP 验证码（`/^\d{6}$/`），并受法律保全（`legal_hold_blocked`）与只读角色（`forbidden_readonly`）约束。

### 幂等性
- 法定 30 天回复倒计时（`DSAR_STATUTORY_REPLY_DAYS = 30`、`DSAR_DUE_SOON_DAYS = 5`）、四子系统状态汇总（`database`/`object_storage`/`log_archive`/`mail_queue`）与部分失败重试（`retry_failed_subsystems` 仅重试失败子系统）均为纯函数，重复执行结果确定一致。

### 错误处理
- 硬性门禁 2：任一子系统执行失败时，专案整体状态强制锁定为 `partial_failure`，严禁误标 `completed`；目录完备提供 `loading.tsx` 与 `error.tsx` 边界组件。

### 敏感数据
- 全量清洗 36 位原始内部 UUID 为无歧义安全短码（`SAFE_SHORT_ALPHABET` 排除易混淆字符），数据主体标识脱敏展示（`subjectMaskedIdentifier`），时间统一为 `UTC+8`；`secret-scan.mjs` 扫描零命中。

### 规格逐条对照（含法定豁免 / Tokens v2 / 双语对称）
- **法定保留豁免披露**：支持显式列出 `tax_billing`/`audit_trail`/`dispute_evidence` 三类法定豁免范围与依据。
- **Tokens v2 与双语对称**：零硬编码十六进制色值与危险 DOM 调用；`messages.en.json` 与 `messages.zh-CN.json` 共 164 键 100% 对称。

## 4. 发现清单表

| 编号 | 级别 | 位置 | 描述 | 状态 |
| --- | --- | --- | --- | --- |
| — | Info | 全量评审范围 | 逐行代码审阅、12 项锁测、类型检查与静态扫描均未发现阻塞性或安全缺陷。 | 无阻塞项 |

## 5. 结论

经独立源码审阅与本地门禁实测，任务 `OPS-DSAR-CASE-WORKFLOW`（PR #1427）完整落实了 DSAR 控制者/处理者角色辨析、身份核验硬门禁、四类合规处置、法律保全拦截与部分失败精准重试，12 项锁测与 `tsc --noEmit` 全部通过，评审结论为 `APPROVED`。
