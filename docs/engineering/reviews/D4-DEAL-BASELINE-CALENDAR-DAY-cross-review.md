# 独立交叉评审报告：D4-DEAL-BASELINE-CALENDAR-DAY

- **评审任务 ID**：`XR-D4-DEAL-BASELINE-CALENDAR-DAY`
- **原任务 ID**：`D4-DEAL-BASELINE-CALENDAR-DAY`（锁测清单 `.eng/test-locks/D4-DEAL-BASELINE-CALENDAR-DAY-tests.json`）
- **实现作者**：`dot3`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-21`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅 PostgreSQL 商机编辑基线（`listOwnDealEditBaselinesInDb`）将 SQL `DATE` 严格作为纯公历日（`YYYY-MM-DD`）而非本地午夜时间戳处理、在 `Pacific/Apia` 跳过 2011-12-30 午夜及闰日 `2012-02-29` 场景下零偏移且与到期跟进列表（`listOwnDueDealFollowUpsInDb`）保持完全一致的实现与锁定验收测试：
- `packages/db-repositories/tests/d4-deal-baseline-calendar-day.test.ts`
- `.eng/test-locks/D4-DEAL-BASELINE-CALENDAR-DAY-tests.json`
- `packages/db-repositories/src/own-deal-edit-baselines.ts`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/D4-DEAL-BASELINE-CALENDAR-DAY-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/db-repositories exec vitest run tests/d4-deal-baseline-calendar-day.test.ts` → `1 passed (1)`、`4 passed (4)`（4795ms）

## 2. 六维必查项核验

### 租户隔离
在 `UTC` 与 `Pacific/Apia` 两种会话时区下均保持只读成员事务（`transaction_read_only = 'on'`），跨租户（`a` 与 `b`）及跨负责人（`rep` 与 `owner`）严格隔离不串单，未指派与已结单（`WON`）商机均被排除。

### 权限矩阵
`VIEWER`、`SUSPENDED` 成员及跨店成员在 `Pacific/Apia` 会话下同样稳定抛出 `forbidden`，未因时区或日期格式化逻辑放宽任何鉴权。

### 幂等性
无论会话 `TimeZone` 设为 `UTC` 还是跳过 `2011-12-30` 本地午夜的 `Pacific/Apia`，`expectedNextFollowUpOn` 均精确保留 `2011-12-29`、`2011-12-30`、`2011-12-31`、`2012-02-29` 及 `null`，并与 `listOwnDueDealFollowUpsInDb` 输出完全一致；UUID 游标分页结果在两种时区下完全等价。

### 错误处理
大额 `BIGINT` 上限 `9223372036854775807`（`EUR`）与零值 `0`（`JPY`）以精确字符串保留无精度丢失，空日期与空金额保持 `null` 不发生隐式转换。

### 敏感数据
严格仅投影 `{ id, expectedNextFollowUpOn, expected: { amountMinor, currency } | null }`，不暴露商机标题或联系人信息。

### 规格逐条对照
逐条核对 D4-02 / A2-02 / A2-05 SQL `DATE` 纯日历日语义、`Pacific/Apia` 跳日与闰日零偏移、大额金额精确字符串、UUID 分页一致性及权限/租户隔离五项要求，4 项锁定测试全部通过且锁测零篡改。结论 `APPROVED`。
