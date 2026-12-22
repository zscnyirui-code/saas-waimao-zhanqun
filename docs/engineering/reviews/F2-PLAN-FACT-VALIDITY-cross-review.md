# 独立交叉评审报告：F2-PLAN-FACT-VALIDITY

- **评审任务 ID**：`XR-F2-PLAN-FACT-VALIDITY`
- **原任务 ID**：`F2-PLAN-FACT-VALIDITY`（锁测清单 `.eng/test-locks/F2-PLAN-FACT-VALIDITY-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅社媒周计划生成 RPC（`social.generatePlan`）与状态机（`generateWeeklyContentPlan`）基于生成当日 UTC 日期过滤已失效事实、保留替换事实确认流转及拒绝时零副作用的实现与锁定验收测试：
- `packages/rpc-client/tests/f2-plan-fact-validity.test.ts`
- `.eng/test-locks/F2-PLAN-FACT-VALIDITY-tests.json`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/F2-PLAN-FACT-VALIDITY-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --dir packages/rpc-client exec vitest run tests/f2-plan-fact-validity.test.ts` → `1 passed (1)`、`8 passed (8)`（100ms）

## 2. 六维必查项核验

### 租户隔离
计划生成通过进程内管理端 RPC 从当前商户自身事实台账读取数据，不接收调用方伪造事实快照；测试显式隔离外部 `fetch`、模型网关与邮件适配器，且按 `tenantId` 独立管理计划槽位。

### 权限矩阵
`VIEWER`（`observer`）调用 `social.generatePlan` 稳定返回 `403 forbidden`；未确认的草稿事实（`status: 'DRAFT'`）被严格排除，仅经显式 `facts.confirm` 确认且在有效期内的事实可进入周计划。

### 幂等性
严格遵循 `isFactUsable({ status, valid_until }, nowIso.slice(0, 10))`：在到期日前 1ms（`2032-02-29T23:59:59.999Z`）按生成日判为可用并生成全部排期槽位；在到期日 UTC 午夜（`+0ms`、`+1ms`、`+86400000ms`）即便事实仍为 `CONFIRMED` 亦拒绝使用；过滤发生在计数与跨平台（`linkedin`/`facebook`）轮转之前，公司与商品有效事实按确定顺序轮转分配。

### 错误处理
无可用有效事实时稳定抛出 `precondition_failed`（HTTP `412`）；无论此前是否已有存量周计划，连续多次拒绝均不修改原事实台账、不追加也不误删已有计划槽位。

### 敏感数据
离线测试环境无外网调用与凭据泄露，仅引用确认后的合规公司/商品事实 ID（`sourceFactId`）生成排期槽位。

### 规格逐条对照
逐条核对 F2-01 / F2-04 生成日精准有效期边界（`T-1ms` 可用、`T+0ms` 失效）、草稿与未授权角色拦截、先过滤后计数轮转以及重复拒绝零副作用全部要求，8 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
