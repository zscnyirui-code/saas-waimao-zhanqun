# 独立交叉评审报告：E1-PROFORMA-TOTAL-CONSISTENCY

- **评审任务 ID**：`XR-E1-PROFORMA-TOTAL-CONSISTENCY`
- **原任务 ID**：`E1-PROFORMA-TOTAL-CONSISTENCY`（锁测清单 `.eng/test-locks/E1-PROFORMA-TOTAL-CONSISTENCY-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅形式发票（Proforma Invoice）总额与明细行小计精确一致性校验（含多币种小数位、零元样品单、安全整数上限与溢出拒绝）实现及锁定验收测试：
- `packages/transactional-docs/tests/e1-proforma-total-consistency.test.ts`
- `.eng/test-locks/E1-PROFORMA-TOTAL-CONSISTENCY-tests.json`
- `packages/transactional-docs/src/proforma.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/E1-PROFORMA-TOTAL-CONSISTENCY-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --dir packages/transactional-docs exec vitest run tests/e1-proforma-total-consistency.test.ts` → `1 passed (1)`、`13 passed (13)`（15ms）

## 2. 六维必查项核验

### 租户隔离
纯内存无状态渲染函数，仅依赖单次传入的 `quote.tenantId` 与已审批快照，不读写全局状态；正常渲染与抛错拒单路径下输入对象均保持完全不可变（`structuredClone` 严格相等）。

### 权限矩阵
已审批有效快照（`SENT` + `approvedByUserId`）渲染为 `OFFICIAL_ACTIVE`；当 `payoutAccountInCooldown === true` 时，24h 防诈骗冷静期校验仍优先于总额一致性校验执行，统一抛出 `precondition_failed`。

### 幂等性
按最小货币单位（minor units）统一校验 `BigInt` 累加和等于 `totalAmountMinor`，覆盖 `USD`（2 位小数）、`JPY`（0 位小数）与 `KWD`（3 位小数）三类指数币种及零元免费样品单，HTML、纯文本与 `contentSha256` 完全确定可复现；渲染器仅校验权威总额，绝不自动重算改价。

### 错误处理
严格拦截 1 最小单位偏差（含 `JPY` 单行差 1 日元）、非零明细配零总额、非整数数量或单价（如 `1.5 * 2`）、单行小计溢出及多项安全小计累加超过 `Number.MAX_SAFE_INTEGER` 的聚合溢出，统一抛出 `AppError('invalid_input')`，且恰好等于 `Number.MAX_SAFE_INTEGER` 的多行合法汇总正常放行。

### 敏感数据
仅输出业务单据所需脱敏账号与防伪核验链接，所有金额与文案格式化严格受控无敏感信息外泄。

### 规格逐条对照
逐条核对 E1-01 / E1-05 多币种小计与总额一致、拒绝自动重算、零总额严格区分、安全整数上限与聚合溢出防护、整数契约及冷静期优先级，13 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
