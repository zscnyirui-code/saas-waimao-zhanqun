# FU-C3-PUCK-D-GW-2G 第一批：按次计价端点不接文本请求（2026-12-04）

> **更正（2026-12-04）**：§1 的调用前预估与已锁定的 GW 验收测试冲突（`packages/ai-gateway/tests/fu-c3-puck-d-gw-assembly.test.ts` GW-P3“美元钱包余额 1 照常成功”、`apps/admin/tests/fu-c3-puck-d-gw-runtime.test.ts` GW-B12“余额不够这一笔时仍调用并记录”），这两条锁定的是 GW 规格 R-1 接受的口径。改口径属于产品与资金决策，需所有者裁定并批准改这两条锁定用例，**本批不做 §1**，只做 §2。§1 保留作为待裁定的方案。

依据：`docs/engineering/FU-C3-PUCK-D-GW-SPEC.md` §4、§14 R-1；FU-C3-PUCK-D-GW 安全预审 C2、P2。本批只改 `packages/ai-gateway/src/runtime-assembly.ts` 的装配层与 `packages/db-repositories/src/model-gateway-store.ts` 的快照读取，不改 `gateway.ts`，不加迁移，不改已锁定测试。冻结（hold）、重放取回结果、分端点记账、发起者国家仍留在本任务后续批次。

## 1. 调用前的最坏情况预估（C2）

现状：网关只要求可用余额大于 0，余额只有 1 micro 的租户每次调用都由平台垫付（最多 3 次结构化尝试 × 4000 输出 token）。

`createStoreBackedGateway` 在现有前置拒绝之后、交给 `createModelGateway` 之前，计算本次请求的最坏情况费用 `estimateMicrosUsd`，可用余额（折成美元）小于它时抛 `AppError('insufficient_balance')`：传输 0 调用，不写 `model_call`、`usage_charge`。

导出纯函数 `estimateWorstCaseChargeMicrosUsd(snapshot, request): number`：

- 尝试次数 `attempts`：`request.outputSchema` 存在时为 3（与网关的结构化重试上限一致），否则 1。
- 输入 token 上限 `inputTokens`：`JSON.stringify(request.variables)` 的 UTF-8 字节数（token 数不超过字节数，取它作上界）。
- 输出 token 上限 `outputTokens`：`request.maxOutputTokens`，没有时 4000。
- 候选端点：快照里 `modalities` 含 `request.modality` 且映射后有效（`mapEndpoint` 不为 null）的端点；对每个候选按 `tokenCostMicros`（`@platform/core`，与网关同一计价函数）算 `attempts × (inputTokens × 输入价 + outputTokens × 输出价)`，取最大值作原价，再按快照的加价率用 `applyMarkup` 得到 `estimateMicrosUsd`。
- 没有候选端点时返回 0（由网关路由照旧拒绝）。

可用余额折美元：

- 钱包币种为 USD：`wallet.availableMicros`。
- 其他币种：快照的 `wallet.availableUsdMicros`（新增可选字段，由 SQL 存储按快照所用汇率折算、向下取整）。该字段缺失（`undefined`）时跳过本预估检查，行为与现在一致。
- `wallet` 为 null：照旧由网关的余额闸拒绝。

SQL 存储 `loadSnapshot`：非 USD 钱包在已取到汇率时填 `availableUsdMicros`（用与扣费触发器相同的汇率行，向下取整，不为负）；USD 钱包可不填。

## 2. 按次计价的端点不接文本请求（P2）

现状：端点价目单位是 `IMAGE` 或 `VIDEO_SECOND`、同时又声明支持 `TEXT` 时，文本请求按 token 计价为 0，调用免费。

改为：价目单位不是 `TOKEN` 的端点，在明确给出 `request.modality` 且为 `TEXT` 或 `VISION` 的请求里不进入运行时上下文（映射为 null，不参与路由）。`modality` 缺失时保持现有行为（已锁定的 GW-P1 用例不带 modality，要求这类端点保留并带 `unitPriceMicrosUsd`）。价目单位为 `TOKEN` 的端点行为不变。

## 3. 验收要点（本批只验第 5、6 条；1–4 条随 §1 待裁定）

1. 余额充足（不少于预估）时照常成功，扣费与现在一致。
2. 余额大于 0 但小于预估：`insufficient_balance`，传输 0 调用，无 `model_call`、`usage_charge`、钱包流水；重放 3 次结果相同。
3. 预估公式：结构化与非结构化的尝试次数、`maxOutputTokens` 缺省 4000、按字节数估输入（含中文多字节）、多端点取最大、加价率生效。
4. 非 USD 钱包按 `availableUsdMicros` 判断；该字段缺失时不做预估检查。
5. 按次计价端点在文本请求里被排除：它是唯一候选时请求被路由拒绝（不是免费成功）；与 TOKEN 端点并存时只走 TOKEN 端点。
6. 跨租户：A 的余额不影响 B 的预估判断。
