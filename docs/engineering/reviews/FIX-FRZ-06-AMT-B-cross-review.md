# 交叉评审报告：FIX-FRZ-06-AMT-B · 收款实收金额对账、REFUNDED 校验与数据库事件约束

- 任务编号：`FIX-FRZ-06-AMT-B`
- 交叉评审任务：`XR-FIX-FRZ-06-AMT-B`
- 实现作者（actor）：`claude`（实现分支 `claude/project-thread-du7ewm-o`，PR `#67`）
- 评审作者（actor）：`gemini`（评审分支 `agent/gemini-xr-fix-frz-06-amt-b-1209`）
- 评审结论：`APPROVED`

## 必查六维清单（J2-04）

- [x] **租户隔离**：新增数据库迁移（`payment_event` 金额约束触发器/函数）与对账服务均严格按 `tenant_id` 隔离，PGlite 全量 SQL 断言脚本与 `db` 17/17 测试文件（500 passed）全绿。
- [x] **权限矩阵**：收款回调与对账仅接受匹配原单与实收金额/币种的合法推进；`REFUNDED` 分支要求原单先处于成功态并核对金额币种，防止跳过 `SUCCEEDED` 直接退款或伪造金额。
- [x] **幂等性**：`HostedPaymentSession` 新增 `settledAmountMinor` / `settledCurrency` 并在 `SUCCEEDED` 回调时落定；`trade-payments` 97/97（含 `fix-frz06-amt-b.test.ts` 30/30）、`adapters` 930/930（含 `fix-frz06-amt-b.test.ts` 17/17）验证幂等重放与异常状态拒绝无回归。
- [x] **错误处理**：库层 `payment_event` 对缺失金额或金额不匹配的成功事件失败关闭；服务层与适配器层确定性报错不静默吞错。
- [x] **敏感数据**：保持 `assertNoCardholderData` 无卡号红线；测试全部使用合成收款与退款数据，无真实商户数据（J2-08）及明文密钥。
- [x] **规格逐条对照**：对照任务验收条件（适配器实收金额币种字段、对账 `REFUNDED` 分支金额币种与前置成功态校验、`payment_event` 库层金额约束）逐条核验全部落实；锁定清单 `.eng/test-locks/FIX-FRZ-06-AMT-B.json` 3/3 指纹一致，关联全量测试通过。（注：如实现方备注所示，仅在 PGlite 验证，尚未在真实 PostgreSQL 实例端到端验证；预审记录的 L1–L7 均属低级观察，不阻塞通过。）

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 无 | - | 未发现 High / Medium 级阻塞缺陷（原安全预审所记 L1–L7 低级观察均已诚实记录在任务备注，不阻塞通过）。 | 实测（`db` 500、`trade-payments` 97、`adapters` 930）+ 读代码核验 | - |

## 核验命令记录

- 测试文件指纹核验：
  - `node tools/eng/collab.mjs verify-tests .eng/test-locks/FIX-FRZ-06-AMT-B.json` → `{"ok": true, "checked": 3, "mismatches": []}`
- 关联包全量测试：
  - `pnpm --filter @platform/trade-payments test` → `5 passed (5)`，`97 passed (97)`（其中 `fix-frz06-amt-b.test.ts` 30/30）
  - `pnpm --filter @platform/adapters test` → `13 passed (13)`，`930 passed (930)`（其中 `fix-frz06-amt-b.test.ts` 17/17）
  - `pnpm --filter @platform/db test` → `17 passed (17)`，`500 passed | 6 skipped (506)`
- 评审报告结构校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-FRZ-06-AMT-B-cross-review.md`
