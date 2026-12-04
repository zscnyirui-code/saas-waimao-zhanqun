# FU-C3-PUCK-D-GW：商户后台按会话租户装配模型网关运行时（设计，2026-12-04）

状态：设计稿，供实现者与独立测试作者使用。本文只读调研得出，没有跑过任何新代码；文中“RLS 允许”一律按迁移脚本推断，**未在 PGlite 或真库上实测**，由第一批验收测试证实。

依据：H1（模型网关）、A5（钱包）、I4（计量）、C3-14（AI 一句话修改）、H2-03（工作流幂等）、裁定 R-012、R-035、R-079、R-080、R-081；上一批规格 `docs/engineering/C3-PUCK-D-SPEC.md`。

## 0. 结论摘要

1. **第一批不新增迁移**。现有表足够支撑“装配 + 余额闸 + 落账 + 请求级幂等”，但有 9 处缺口（§10）。凡需要迁移的补法都放到后续：`packages/migration-auditor/tests/migration-auditor.test.ts` 第 53–62 行写死“72 份迁移、65 份业务”，该文件在 `.eng/test-locks/locks-migration-auditor-tests.json` 里锁定，加一份迁移就要所有者裁定改锁。
2. **商户后台进程拿不到平台角色**。`packages/db/src/entries.ts` 里 `admin` 入口只有 `app_user`、`app_auth`。所以运行时只能经 `db.asTenant` 读写，全平台总闸（`model_spend_cap` 的 `PLATFORM_TOTAL` 行与跨租户用量）在这个进程里读不到，按 R-079 留给平台任务与 LiteLLM 全局预算。
3. **仓库里没有真实的模型传输适配器**。`packages/adapters` 的 `ModelGatewayAdapter` 只有内存版 `createBuiltinModelGatewayAdapter`，形状也不是 `LlmTransport`；`packages/orchestration/src/index.ts` 的 `createDeterministicLocalTransport` 是确定性假模型。第一批用注入的假传输完成全部验收，`getModelGateway(session)` 在第一批里**仍然恒返回 null**（凭据与真实传输都没有），如实不算真实集成。
4. **网关不改**。`packages/ai-gateway` 现有文件与锁定测试不动，只加新文件。网关缺的三样（按请求过滤同意书的数据级别、调用前查重、调用记录与扣费同事务）由外面一层“按请求装配”的包装补上。
5. **请求级幂等用现成的 `workflow_run`**（`UNIQUE (tenant_id, idempotency_key)`，H2-03），在调模型之前登记；重放不调模型、不扣费、不返回结果。

## 1. 调研到的关键事实

| 事实 | 出处 |
|---|---|
| 网关每次 `invoke` 的顺序：数据级别 → 保护性上限 → `choiceForTask` → 路由五条硬规则 → `walletGate.available()` → 编译 Schema → 脱敏 → `promptVersionForTask` → 传输（结构化最多 3 次，主端点抛错切备用）→ `walletGate.charge()` → `onCallRecorded()` → 返回或抛错 | `packages/ai-gateway/src/gateway.ts` |
| `charge()` 的入参只有加价后的总额与 `meta { callId, endpointKey, provider, usedFallback, attempts }`，没有 token 数与原价；`onCallRecorded` 的 `ModelCallRecord` 才有 `usage`、`rawCostMicrosUsd`、`chargedMicrosUsd` | 同上、`src/types.ts` |
| 网关不查重：同一个 `idempotencyKey` 再调一次，模型会再跑一遍 | 同上 |
| 网关的同意书快照 `CnProcessingConsentSnapshot` 没有数据级别；库里的同意书有 `data_levels`，`model_call` 的写入触发器按级别核（`app_cn_consent_covers`） | `0200_h1_model_routing.sql` |
| 端点类别：网关是 `CN_DIRECT / OPEN_OFFSHORE / RESTRICTED`，库里是 `CN_HOSTED / OPEN / RESTRICTED_VENDOR` | 同上 |
| 商户选型按任务类别（`model_choice.task_category` 九种），网关按任务键；代码里没有“任务键 → 类别”的映射 | `0200`、`0207` |
| 计费以价目表为准：`usage_charge` 要求 `price_list_id` 等于发生时生效的版本、`price_micros = ceil(cost × (1 + markup))`、非美元钱包按所记汇率 `ceil` 折算；插入即由触发器记一条 `wallet_ledger` 并带动 `balance_gate`，不够扣由 CHECK 拒绝 | `0150_a5_price_fx.sql`、`0151_a5_wallet_ledger.sql` |
| `app_user` 对 `usage_charge`、`wallet_ledger` 只有读和增；对 `model_call`、`workflow_run` 有增删改查（基线授权） | `0002_rls.sql`、`0151` |
| `model_call.status` 只有 `OK / ERROR / TIMEOUT / FALLBACK_OK`，`idempotency_key` 可空；R-080（先登记 `PENDING` 再发请求）、R-081（幂等键非空）没有落到迁移里 | `0001_init.sql`、`0200`、`0945` |
| `model_spend_cap` 没有任何预置行（`FRZ04-AUDIT-AND-DECISIONS.md` 第 95 行写的“0207 默认行”实际不存在）；迁移里也没有任何 `model_endpoint`、`price_list`、`model_preset`、`prompt_version` 的种子 | `0207_h1_presets_caps.sql`，全目录检索 |
| `asTenant` 不能嵌套，事务句柄随事务结束失效 | `packages/db/src/client.ts` |
| 锁定测试要求：`getModelGateway({tenantId, userId})` **同步**返回，凭据未配时为 `null`；`createGatewayProposer(gateway).propose(...)` 默认 `dataLevel: 'INTERNAL'`、`initiator: { kind: 'MEMBER', country: null }`，可注入 `newIdempotencyKey` | `apps/admin/tests/c3-puck-d-review.test.ts:326`、`c3-puck-d-gateway.test.ts:134–226` |
| 模型供应商密钥只许挂在 LiteLLM 容器上（J5-07，`packages/oss-governance/src/audit.ts` 的 `MODEL_PROVIDER_SECRET_PATTERN`）；应用进程只应持有租户的虚拟密钥 | `infra/selfhosted/README.md` |

## 2. 推荐方案

### 2.1 分层与文件

| 层 | 文件（新建，除注明外） | 职责 | 依赖 |
|---|---|---|---|
| 纯装配 | `packages/ai-gateway/src/runtime-assembly.ts` | 快照类型、存储端口 `GatewayRuntimeStore`、`buildRuntimeContext`（快照 → `GatewayRuntimeContext`）、`createStoreBackedGateway`（按请求装配的 `ModelGateway`）、任务键到类别的映射 | 只依赖 `@platform/core` 与本包，**不依赖数据库** |
| SQL 存储 | `packages/db-repositories/src/model-gateway-store.ts` | `createSqlGatewayRuntimeStore(db, who)`：一个只读事务读快照，一个写事务记调用并扣费 | `@platform/db`、`@platform/core`，`import type` 自 `@platform/ai-gateway`（`package.json` 加依赖）。只从子路径 `@platform/db-repositories/model-gateway-store` 引用，不并入 `index.ts` |
| 后台装配 | `apps/admin/src/server/model-gateway.ts`（改） | `readModelGatewayEnv`、`createSessionModelGateway`、`getModelGateway` | 上两层 |
| 请求登记 | `apps/admin/src/server/ai-edit-run.ts` | `claimAiEditRun`、`finishAiEditRun`（写 `workflow_run`） | `@platform/db` |
| 动作逻辑 | `apps/admin/src/server/ai-propose.ts` | `proposeAiEdit`：把 `aiProposeAction` 的逻辑搬出来以便测试 | — |
| 错误文案 | `apps/admin/src/editor/ai-errors.ts` | `publicAiErrorMessage` | `@platform/i18n` |
| 数据级别 | `apps/admin/src/editor/ai-data-level.ts` | `classifyAiEditDataLevel` | `@platform/ai-gateway` 的 `redactPiiPayload` |
| 既有文件小改 | `apps/admin/src/editor/ai-gateway-proposer.ts`、`apps/admin/src/app/editor/actions.ts`、`apps/admin/src/app/editor/ai-panel.tsx`、`packages/i18n/messages/{zh-CN,en}.json`、`apps/admin/package.json`、`apps/admin/next.config.ts`（`transpilePackages` 加 `@platform/ai-gateway`、`@platform/db-repositories`） | 见各节 | — |

不改：`packages/ai-gateway` 现有源文件、`packages/core`、任何迁移、任何已锁定的测试。

### 2.2 一次 AI 修改的时序与事务

```
aiProposeAction(data, instruction, locale, requestKey)
  └ proposeAiEdit
      1. 校验指令、页面、requestKey；assertMemberCan('page.edit')；读首页草稿        （既有事务）
      2. T0  claimAiEditRun：INSERT workflow_run … ON CONFLICT DO NOTHING           （asTenant，写）
             没插进去 = 重放 → 直接返回“重复提交”，结束
      3. gateway.invoke（createStoreBackedGateway）
           T1  store.loadSnapshot                                                  （asTenant，readOnly）
           前置拒绝（租户状态、调用键已用过、缺汇率）
           createModelGateway(buildRuntimeContext(...)).invoke
               └ 传输（假传输 / 第二批的 LiteLLM）                                  （不在任何数据库事务里）
               └ charge()：只登记金额
               └ onCallRecorded → T2 store.recordCall：model_call + usage_charge     （asTenant，写，同一事务）
      4. reviewAiProposal
      5. T3  finishAiEditRun：UPDATE workflow_run                                    （asTenant，写）
```

模型请求发出期间不持有任何数据库事务。每个事务都以会话成员的身份走 `db.asTenant({ tenantId, userId, actor: 'MEMBER' })`；T1 传 `readOnly: true`。全程不调用 `asPlatform`、`asSystem`、`asPublic`。

### 2.3 新增接口（签名）

`packages/ai-gateway/src/runtime-assembly.ts`

```ts
export const TASK_CATEGORY_BY_TASK_KEY: Readonly<Record<string, string>>   // 第一批只有 { 'site.patch': 'SITE_EDIT_ASSISTANT' }
export const PLATFORM_CAP_NOT_EVALUATED = Number.MAX_SAFE_INTEGER

export interface RuntimeEndpointRow {
  id: string; key: string; provider: string; model: string
  restrictionClass: string            // OPEN / CN_HOSTED / RESTRICTED_VENDOR，别的值丢弃该端点
  dataRegion: string; modalities: string[]; contextWindowTokens: number | null; enabled: boolean
  trainsOnData: boolean | null; retentionDays: number | null; zeroRetentionEnabled: boolean | null
  /** 生效价目表里这个端点的价目；没有就是未定价，端点不进网关 */
  price: { priceItemId: string; unit: 'TOKEN' | 'IMAGE' | 'VIDEO_SECOND'
           inputCostPerMtokMicros: number | null; outputCostPerMtokMicros: number | null
           cachedCostPerMtokMicros: number | null; unitCostMicros: number | null } | null
  /** 本次任务类别上最近一次有结论的评估；score、threshold 为 0–100 的整数 */
  evaluation: { passed: boolean; score: number; threshold: number } | null
}

export interface GatewayRuntimeSnapshot {
  tenantId: string
  todayUtc: string                    // 'YYYY-MM-DD'，取数据库时钟
  loadedAt: string                    // 数据库 now() 的文本（timestamptz::text），原样回传作 occurred_at，不经 JS Date（免得丢微秒）
  tenantStatus: string
  taskCategory: string | null
  priceList: { id: string; markupBps: number } | null
  endpoints: RuntimeEndpointRow[]
  providerPolicies: { provider: string; supportedCountries: string[]; criteria: string[] }[]
  eligibilities: { provider: string; status: string; reviewDueOn: string | null }[]
  cnConsent: { signedBy: string; docVersion: string; dataLevels: string[]; providers: string[] } | null
  choice: { source: 'TENANT' | 'PRESET_STANDARD'; primaryEndpointKey: string; fallbackEndpointKey: string | null } | null
  gatewayKeys: { scope: 'CN' | 'OVERSEAS'; externalKeyId: string; allowedEndpointKeys: string[]; status: string }[]
  spend: { tenantCapMicros: number | null; tenantSpentMicros: number; taskCapMicros: number | null; taskSpentMicros: number }
  promptVersion: { promptKey: string; version: number } | null
  wallet: { currency: string; availableMicros: number; fxRateId: string | null } | null
  duplicateCall: boolean
}

export interface GatewayRuntimeStore {
  loadSnapshot(input: { taskKey: string; taskCategory: string | null; idempotencyKey: string }): Promise<GatewayRuntimeSnapshot>
  /** 调用记录与扣费同一事务；返回是否真的记了一笔扣费 */
  recordCall(input: { record: ModelCallRecord; snapshot: GatewayRuntimeSnapshot }): Promise<{ modelCallId: string; charged: boolean }>
}

export function buildRuntimeContext(
  snapshot: GatewayRuntimeSnapshot,
  request: Pick<ModelRequest, 'taskKey' | 'dataLevel'>,
  parts: { transport: LlmTransport; walletGate: WalletGate; onCallRecorded: (r: ModelCallRecord) => Promise<void> },
): GatewayRuntimeContext

export function createStoreBackedGateway(deps: {
  store: GatewayRuntimeStore | (() => Promise<GatewayRuntimeStore>)
  transport: LlmTransport
}): ModelGateway
```

`packages/db-repositories/src/model-gateway-store.ts`

```ts
export function createSqlGatewayRuntimeStore(
  db: Db,
  who: { tenantId: string; userId: string | null; actor: 'MEMBER' | 'SYSTEM' | 'BUYER' },
): GatewayRuntimeStore
```

`apps/admin/src/server/model-gateway.ts`

```ts
export type ModelGatewayEnv = { ok: true; baseUrl: string } | { ok: false; missing: string[] }
export function readModelGatewayEnv(env: Readonly<Record<string, string | undefined>>): ModelGatewayEnv
export function createSessionModelGateway(session: PageSession, deps: { db: () => Promise<Db>; transport: LlmTransport }): ModelGateway
export function getModelGateway(session: PageSession): ModelGateway | null     // 签名不变，保持同步
```

`apps/admin/src/server/ai-edit-run.ts`

```ts
export const AI_EDIT_WORKFLOW_KEY = 'W3_SITE_AI_EDIT'
export type AiEditClaim = { created: true; runId: string; modelCallKey: string } | { created: false }
export function claimAiEditRun(db: Db, session: PageSession, requestKey: string, refs: { siteId: string | null; pageId: string | null; locale: string }): Promise<AiEditClaim>
export function finishAiEditRun(db: Db, session: PageSession, runId: string, outcome: { ok: true; callId: string } | { ok: false; code: ErrorCode }): Promise<void>
```

`apps/admin/src/server/ai-propose.ts`

```ts
export interface ProposeAiEditDeps { db: Db | null; gateway: ModelGateway | null; uiLocale: EnabledAdminLocale; allowSandbox: boolean }
export function proposeAiEdit(deps: ProposeAiEditDeps, session: PageSession,
  input: { data: unknown; instruction: unknown; locale: unknown; requestKey: unknown }): Promise<AiProposeResult>
```

## 3. `GatewayRuntimeContext` 每个字段的来源

全部在 T1（`asTenant`，`readOnly: true`，角色 `app_user`）里读。“RLS”一列写的是 `app_user` 能看到什么。金额列一律 `::text` 取回再过 `safeInt`，日期用 `to_char(…, 'YYYY-MM-DD')`，不依赖驱动的类型解析。

| 字段 | 来源 | RLS | 取法与缺数据时的行为 |
|---|---|---|---|
| `tenantId` | 会话 | — | 只取会话，不取任何入参 |
| `today` | `to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD')` | — | 数据库时钟，UTC（R-079 按 UTC 日切） |
| `markupBps` | 生效价目表 `price_list.markup_bps`；生效版本用 `a5_price_list_in_effect(now())` | 平台表，只读已发布的 | 没有生效价目表：`endpoints` 给空 Map，路由以 `not_found` 拒绝；`markupBps` 不传 |
| `endpoints` | `model_endpoint` 连生效价目表里的 `price_item`（`kind = 'MODEL'`、`model_endpoint_id` 相同），再连本任务类别最近一次有结论的 `eval_run` | 平台表，商户可读 | 见 §3.1。未定价或类别不认识的端点不进 Map |
| `providerPolicies` | `provider_policy`（`provider`、`supported_countries`、`criteria`） | 平台表，商户可读 | `checksIncorporationCountry = criteria 含 ENTITY_LOCATION`，`checksBeneficialOwnerCountry = criteria 含 OWNERSHIP_CONTROL`。没有行即空 Map，受限端点一律不过地区检查 |
| `eligibilities` | `tenant_ai_eligibility`（`provider`、`status`、`review_due_on`） | 租户表，只读本租户 | **不读 `basis`、`evidence`**（PII）。没有行即空 Map，等同 UNKNOWN（H1-08） |
| `cnConsent` | `cn_processing_consent` 里 `revoked_at IS NULL` 的那一行（唯一索引保证至多一行） | 租户表，只读本租户 | 映射成 `{ active: true, signedByOwnerId: signed_by, version: doc_version, providers }`。**本次请求的 `dataLevel` 不在 `data_levels` 里时传 `null`**（网关的快照没有级别这一维，只能按请求过滤）。没有行传 `null` |
| `choiceForTask` | 先 `model_choice`（本租户、本类别），没有再取 `model_preset` 的 `STANDARD`（同类别）；两处都把端点 id 连回 `model_endpoint.key` | 前者租户表，后者平台表可读 | 任务键不在 `TASK_CATEGORY_BY_TASK_KEY` 里、或两处都没有：返回 `null`，网关抛 `not_found`。第一批不传 `minEvalScore`（检查类任务不在本批） |
| `promptVersionForTask` | `prompt_version` 里 `task_key` 相同、`prompt_key = task_key`、`status = 'ACTIVE'` 的那一行 | 平台表，商户可读 | 返回 `` `${prompt_key}@${version}` ``。没有行时**抛** `AppError('precondition_failed')`（此时传输层 0 调用、未扣费），不回落到网关的默认 `'v1.0.0'` |
| `gatewayKeys` | `gateway_key`（`scope`、`external_key_id`、`allowed_endpoint_keys`、`status`） | 租户表，只读本租户 | **永远传对象，不传 `undefined`**：某个 `scope` 没有 `ACTIVE` 行时，该侧 `keyId` 给空串、白名单给空集，网关对这一侧的端点抛 `forbidden`（第二道防线失败关闭）。**不读 `key_enc`** |
| `spendProtection` | 上限：`model_spend_cap` 里 `scope = 'PER_TENANT'`、`task_key IN ('*', 本任务键)`；用量：`model_call` 当日（UTC）`sum(cost_micros)`，整体与本任务键各一 | 上限表有 RESTRICTIVE 策略，只看得到默认行与本租户行；`model_call` 只读本租户 | 同一 `task_key` 下本租户行整行取代默认行（R-079）。没有 `'*'` 的适用行：传 `null`，网关抛 `budget_exceeded`（查不到即拒绝）。有本任务键的行才填 `taskDailyCap…`。`platformDailyCapMicrosUsd = PLATFORM_CAP_NOT_EVALUATED`、`platformSpentTodayMicrosUsd = 0`，见缺口 G-2。`tenantThrottleThresholdMicrosUsd` 不填（没有这一列） |
| `walletGate` | `wallet` 连 `balance_gate`（`currency`、`available_micros`） | 租户表，只读本租户 | 见 §4 |
| `transport` | 注入 | — | 见 §5 |
| `onCallRecorded` | 写 `model_call`、`usage_charge` | 见 §6 | 见 §6 |

### 3.1 端点行映射成 `ModelEndpointDef`

| `ModelEndpointDef` | 取值 |
|---|---|
| `key / provider / model / dataRegion / modalities / enabled` | 同名列 |
| `category` | `OPEN → OPEN_OFFSHORE`、`CN_HOSTED → CN_DIRECT`、`RESTRICTED_VENDOR → RESTRICTED`；别的值丢弃该端点 |
| `contextWindow` | `context_window_tokens`，空按 0 |
| `inputPricePerMillionMicros / outputPricePerMillionMicros` | `price_item.input_cost_per_mtok_micros / output_cost_per_mtok_micros`（**原价**，加价由网关按 `markupBps` 算）。`model_endpoint` 自己的价格列不用于计费：价目表发布后是快照（A5-04） |
| `cachedPricePerMillionMicros` | `cached_cost_per_mtok_micros`，空时按输入原价（不少收） |
| `unitPriceMicrosUsd` | `unit` 为 `IMAGE / VIDEO_SECOND` 时取 `unit_cost_micros`，此时三个 token 价给 0 |
| `supportsStructuredOutput` | `evaluation?.passed === true`。库里没有这一列，按 H1-18、H1-24“在该类别上过了评估才上架”推出（假设 A-1，见 §14） |
| `evalScores` | 有评估时 `{ [taskKey]: score }`，否则不填 |
| `terms` | `trains_on_data ?? true`、`zero_retention_enabled ?? false`、`retention_days ?? Number.MAX_SAFE_INTEGER`（没核对过的按最不利） |

评估取法：`eval_run` 里 `task_category` 等于本类别、`status IN ('PASSED', 'FAILED')`，每个端点按 `started_at` 取最新一条；`score`、`threshold` 是 0–1 的五位小数，用 `parseDecimal(…, 5)` 与 `mulDiv` 换成 0–100 的整数，不过浮点。

### 3.2 `createStoreBackedGateway` 在交给网关之前做的事

按顺序，任何一条不过都在传输层调用之前抛错：

1. `request.idempotencyKey` 长度不在 1–200：`invalid_input`。
2. `snapshot.tenantStatus` 是 `SUSPENDED` 或 `CLOSED`：`forbidden`。
3. `snapshot.duplicateCall`（本租户已有同键的 `model_call`）：`idempotency_conflict`。
4. 钱包币种不是 `USD` 且 `wallet.fxRateId` 为空：`precondition_failed`（扣不了费就不开工）。
5. `request.modality` 不是 `TEXT` 或 `VISION`：`not_implemented`。图片张数、视频秒数不在 `ModelCallRecord` 里（G-8），记不了账就不开工。

然后 `createModelGateway(buildRuntimeContext(snapshot, request, parts)).invoke(request)`。每次 `invoke` 重新读快照，不跨请求缓存：H1 验收要求“撤回同意书后 1 分钟内不再进境内端点”，不缓存即刻生效。

## 4. `walletGate`：没有现成的数据库实现，写最小适配

现状：`packages/adapters/src/wallet-ledger.ts` 的 `BuiltinWalletLedger` 是内存账本，`gateForTenant` 的余额不在库里，不能用在真实路径上。库这边 A5 的表与触发器齐全，缺的只是一个把 `WalletGate` 接到表上的适配。

适配放在 `createStoreBackedGateway` 里，每次 `invoke` 新建一个，绑定这次的快照：

| 方法 | 行为 |
|---|---|
| `available()` | 返回快照里的 `{ availableMicros, currency }`；没有钱包返回 `null`（网关抛 `insufficient_balance`，传输层 0 调用） |
| `charge(input)` | **只登记**本次待扣金额（闭包里记 `costMicrosUsd`、`idempotencyKey`），不写库。真正落账在紧接着的 `onCallRecorded` 里与调用记录同事务完成。理由：`charge` 拿不到 token 数与原价，而 `usage_charge` 的 `cost_micros`、`usage_charge_has_usage` 都要；两处分开写也做不到“记了账就一定有调用记录”。网关在 `charge` 与 `onCallRecorded` 之间没有会抛错的步骤 |
| `hold / settle / release` | 抛 `AppError('not_implemented')`。单次模型调用按 `ports.ts` 的约定走即时扣费，不冻结 |

`onCallRecorded` 里核对：登记的金额必须等于 `record.chargedMicrosUsd`，对不上抛 `internal`（防御，不该发生）。

余额口径：网关只查“可用余额 > 0”，不做预估。实际费用超过余额时由 `balance_gate` 的 CHECK 在落账时拒绝，处理见 §6.3。预估与冻结（A5-09、A5-10、R-078）放后续。

## 5. 传输与凭据

### 5.1 现状与缺口

没有可用的真实传输（缺口 G-5）。第一批不写 HTTP 客户端，所有验收用测试里注入的假 `LlmTransport`。

### 5.2 `getModelGateway` 的行为

```ts
export function getModelGateway(session: PageSession): ModelGateway | null {
  const env = readModelGatewayEnv(process.env)
  if (!env.ok) return null
  const transport = liveTransport(env)      // 第一批恒为 null：真实传输在第二批接入
  if (!transport) return null
  return createSessionModelGateway(session, { db: getDb, transport })
}
```

`readModelGatewayEnv` 认三个变量，缺任何一个都是 `{ ok: false, missing }`：

| 变量 | 含义 | 说明 |
|---|---|---|
| `ADAPTER_MODE` | 必须是 `live` | 启动守卫已有的开关（`packages/migration-auditor/src/env-and-release.ts`）；未设或 `sandbox` 即没有真实网关 |
| `LITELLM_BASE_URL` | 自托管 LiteLLM 的地址 | 必须是 `https:`；`APP_PROFILE` 为 `local` 时另许 `http://127.0.0.1` 与 `http://localhost`。带用户名口令的地址拒绝。名字沿用 `packages/adapters/src/oss-builtin-adapters.ts` 里 `replaceGuide` 的写法 |
| `FIELD_ENCRYPTION_KEY` | 解 `gateway_key.key_enc` 用 | `tools/dev/app-env.mjs` 已经在发这个变量，目前没有代码用它 |

后台进程**不接收** `LITELLM_MASTER_KEY` 与任何供应商密钥（`DEEPSEEK_API_KEY` 等）：前者只给开户编排与平台任务，后者只在 LiteLLM 容器里（J5-07）。

`createSessionModelGateway` 是可测试的接缝：测试直接调它并注入假传输，不经环境变量。它内部是 `createStoreBackedGateway({ store: async () => createSqlGatewayRuntimeStore(await deps.db(), { tenantId, userId, actor: 'MEMBER' }), transport })`。

### 5.3 没有网关时不许在不允许沙盒的档位退回沙盒

现在的 `aiProposeAction` 在网关为空时一律用沙盒提议器。`staging`、`production` 的环境矩阵是 `allowSandboxAdapters: false`。`proposeAiEdit` 增加判断：`deps.gateway === null && !deps.allowSandbox` 时返回 `{ ok: false, issues: [editor.aiErrUnavailable] }`，不调沙盒提议器。`allowSandbox` 由 `assertAppBootEnvironment(process.env).allowSandboxAdapters` 得出。`resolveAiProposer` 的既有行为不变（锁定测试覆盖）。

## 6. `onCallRecorded` 写什么

### 6.1 写哪些表

| 表 | 第一批是否写 | 说明 |
|---|---|---|
| `model_call` | 写，每次 `invoke` 一行 | H1-16 的调用记录；写入时由 `model_call_admission` 触发器再核三条硬规则 |
| `usage_charge` | `chargedMicrosUsd > 0` 时写一行 | A5 的消耗明细，只增不改；触发器随即记 `wallet_ledger`（USAGE，负数）并带动 `balance_gate` |
| `wallet_ledger`、`balance_gate` | 不直接写 | 由触发器以调用者身份写；`app_user` 在流水上只能记 USAGE |
| `usage_record`、`cost_daily` | 不写 | `app_user` 没有写权限，这两张是平台任务的日汇总（I4），放后续 |
| `usage_event_outbox` | 不写 | 发给 Lago 的用量事件；自建账本档位下没有对应客户（`billing_customer_map` 无行），接 Lago 时再加，届时与扣费同事务 |

### 6.2 T2 的内容（`store.recordCall`，一个 `asTenant` 写事务）

第一步，调用记录：

```sql
INSERT INTO model_call (tenant_id, run_id, endpoint_id, task_key, data_level, prompt_version,
                        input_tokens, cached_input_tokens, output_tokens, cost_micros, latency_ms,
                        status, error_code, idempotency_key, initiator_kind, initiator_id)
VALUES (…)
ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
RETURNING id
```

| 列 | 取值 |
|---|---|
| `endpoint_id` | 快照里 `record.endpointKey` 对应的端点 id |
| `input_tokens` | `usage.inputTokens + usage.cachedTokens`（库里的口径：缓存命中包含在输入之内） |
| `cached_input_tokens` | `usage.cachedTokens` |
| `cost_micros` | `record.rawCostMicrosUsd`（供应商原价；保护性上限按它汇总） |
| `status` | 成功且没切备用 `OK`；成功且切了备用 `FALLBACK_OK`；失败 `ERROR` |
| `error_code` | 失败时 `record.errorCode` |
| `idempotency_key` | `record.idempotencyKey` |
| `initiator_kind / initiator_id` | `record.initiatorKind`；`MEMBER` 时填会话用户，否则空 |
| `run_id` | 幂等键形如 `wf:<uuid>:<步骤键>` 时，取 `(SELECT id FROM workflow_run WHERE tenant_id = $tenant AND id = $uuid)`：本租户确有这次运行才填，否则空（不让外键报错）。组合外键 `(tenant_id, run_id)` 保证不会指到别的租户 |

没返回行（同键已有记录）：抛 `AppError('idempotency_conflict')`，整个事务回滚。正常路径上 §3.2 第 3 条已在调用前拦下，走到这里是并发重放，结果是不扣第二次、也不交付第二份结果。

第二步，`record.chargedMicrosUsd > 0` 时记消耗（金额换算放在 SQL 里做，与 CHECK 用同一套 `numeric` 运算）：

```sql
INSERT INTO usage_charge (tenant_id, currency, idempotency_key, occurred_at, charge_kind, task_key, run_id, model_call_id, user_id,
                          price_list_id, price_item_id, input_tokens, output_tokens, cached_tokens,
                          cost_micros, markup_bps, price_micros, fx_rate_id, fx_rate, amount_micros)
SELECT $tenant, w.currency, $key, $loadedAt, 'MODEL', $task, $run, $modelCallId, $userId,
       $priceListId, $priceItemId, $inputTokens, $outputTokens, $cachedTokens,
       $raw, $markupBps, $charged, f.id, f.rate,
       CASE WHEN w.currency = 'USD' THEN $charged ELSE ceil($charged::numeric * f.rate)::bigint END
FROM wallet w LEFT JOIN fx_rate f ON f.id = $fxRateId AND f.quote_currency = w.currency
WHERE w.tenant_id = $tenant
ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
```

| 列 | 取值 |
|---|---|
| `idempotency_key` | 与 `model_call` 相同（R-080：按调用记录的幂等键扣费） |
| `occurred_at` | `snapshot.loadedAt`（`$loadedAt::timestamptz`）：价目版本按开工时刻取，调用中途换版也对得上触发器的核对。快照里的生效价目表必须用同一个 `now()` 求出 |
| `price_list_id / markup_bps` | 快照里的生效价目表 |
| `price_item_id` | 最终端点（`record.endpointKey`）的价目 |
| `input_tokens / cached_tokens` | `usage.inputTokens`、`usage.cachedTokens`（这张表三项分列，输入不含缓存） |
| `cost_micros / price_micros` | `rawCostMicrosUsd`、`chargedMicrosUsd`；后者正是 `applyMarkup(raw, markupBps)`，满足 `usage_charge_markup` |
| `fx_rate_id` | 快照里选定的汇率行：`fx_rate` 中钱包币种、`effective_date` 不晚于 UTC 当日的最新一行；美元钱包为空 |
| `user_id` | 会话用户（成员发起时） |
| `hold_id / budget_scope / is_retry / is_blocked` | 空、空、`false`、`false` |

失败的调用只要产生了用量（例如结构化输出三次都不合格），同样写这两步：照实计费（A5-12、H1-18）。

### 6.3 错误映射

| 情形 | 判定 | 处理 |
|---|---|---|
| 触发器拒绝调用记录 | SQLSTATE `MG001 / MG002 / MG003` | 分别抛 `data_level_forbidden / consent_required / eligibility_required`。事务回滚，不扣费。属于快照与写入之间状态变了的竞态，记一条服务端告警日志（只含错误码、任务键、调用编号） |
| 余额不够扣 | SQLSTATE `23514` 且约束名属于 `balance_gate_balance_not_negative`、`balance_gate_not_overdrawn`、`wallet_ledger_no_overdraft` | 事务回滚后**另开一个事务只写 `model_call`**（`status` 仍按调用结果填，`error_code = 'insufficient_balance'`，其余同上），让这笔成本仍计入保护性上限与对账，然后抛 `insufficient_balance`。结果不交付给商户。两种引擎下错误对象上约束名的字段由实现者核实 |
| 其他数据库错误 | — | 原样抛出，由上层收敛成 `internal` |

无论哪种，`recordCall` 抛错即 `invoke` 抛错：**没记上账就不交付结果**。

### 6.4 幂等键一览

| 键 | 取值 | 唯一性在哪 |
|---|---|---|
| 请求键 | 前端生成的 UUID | 不直接入库 |
| 运行键 | `site.ai_edit:<userId>:<请求键>` | `workflow_run UNIQUE (tenant_id, idempotency_key)` |
| 模型调用键 | `wf:<runId>:propose`（H2-03 的步骤键写法） | `model_call UNIQUE (tenant_id, idempotency_key)` |
| 扣费键 | 同模型调用键 | `usage_charge UNIQUE (tenant_id, idempotency_key)` |
| 流水键 | `usage_charge:<id>`（触发器生成） | `wallet_ledger UNIQUE (tenant_id, idempotency_key)` |

## 7. 请求级幂等键贯通到 `aiProposeAction`

1. **前端**（`ai-panel.tsx`）：用一个 `useRef` 存请求键。指令内容变化、或上一次请求已有结果（成功或失败）时清空；提交时 `ref.current ??= crypto.randomUUID()`，作为第四个参数传给 `aiProposeAction`。另加一个“在途”`ref` 做同步防重入（`busy` 是异步状态，挡不住同一帧内的两次提交）。面板标题旁的“沙盒”标签改为只在返回 `sandbox: true` 时显示。这是浏览器端改动，实现者开写前按 `modern-web-guidance` 查指南并记下 id。
2. **动作**：`aiProposeAction(data, instructionInput, localeInput, requestKeyInput?)` 只做取会话、取库、取网关、取界面语言，然后调 `proposeAiEdit`。
3. **`proposeAiEdit`**：
   - 有网关时 `requestKey` 必须是 UUID（`/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i`，入库前转小写），否则返回 `editor.aiErrMissingRequestKey`，不调模型。沙盒模式不要求、不登记。
   - 权限与页面读取之后、调模型之前 `claimAiEditRun`：

     ```sql
     INSERT INTO workflow_run (tenant_id, workflow_key, workflow_version, status, priority_class,
                               trigger_info, input, budget_micros, idempotency_key)
     VALUES ($tenant, 'W3_SITE_AI_EDIT', '1', 'RUNNING', 'INTERACTIVE',
             $triggerInfo::jsonb, $input::jsonb, 1000000, $runKey)
     ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
     RETURNING id
     ```

     `trigger_info` 只放 `{ source: 'admin.editor.ai_panel', userId }`，`input` 只放 `{ siteId, pageId, locale }`（H2-04：不放业务数据，更不放指令与页面正文）。`budget_micros` 是说明性的单次上限（1 美元），第一批不据此拦截。
   - 没插进去：返回 `{ ok: false, issues: [editor.aiErrDuplicateRequest] }`。不调模型、不扣费、不返回上一次的结果（结果不落库；要“重放取回结果”另议，见后续）。
   - 插进去了：`resolveAiProposer(gateway, uiLocale, { idempotencyKey: claim.modelCallKey, dataLevel })`。`resolveAiProposer` 加第三个可选参数，转成 `createGatewayProposer(gateway, { newIdempotencyKey: () => key, dataLevel })`；不传时行为与现在完全一样。
   - 结束时 `finishAiEditRun`：成功写 `status = 'SUCCEEDED'`、`output = { callId }`；失败写 `status = 'FAILED'`、`error = <错误码>`（只写错误码，不写消息）。两种都写 `finished_at = now()` 与 `cost_micros = (SELECT coalesce(sum(cost_micros), 0) FROM model_call WHERE tenant_id = … AND run_id = …)`。`finishAiEditRun` 自己失败不改变已经得到的结果，只记日志。
   - 审查（`reviewAiProposal`）不通过也算运行成功结束（模型调用已完成并计费），`workflow_run` 记 `SUCCEEDED`。
4. 进程在登记之后崩溃：该行停在 `RUNNING`，同一个请求键此后一律被拒，商户改一下指令或重新提交即换新键。清扫悬挂运行放后续。

## 8. 错误消息脱敏

问题：网关与路由的消息里有端点键、供应商名、任务键（如 `model endpoint not found: <key>`、`tenant is not eligible for restricted provider <provider>`、`endpoint <key> is not allowed on cn virtual gateway key`），现在 `aiProposeAction` 的 `catch` 把 `toAppError(e).message` 原样给了前端。

做法（`packages/core/src/errors.ts` 开头的约定：界面文案按 `code` 查 i18n，不把 `message` 给用户看）：

- `proposeAiEdit` 把“调提议器”单独包一层 `try`。这一段抛出的任何错误都经 `publicAiErrorMessage(e, uiLocale)` 变成文案，**不使用 `message` 与 `details`**。
- 其余路径（指令校验、页面校验、权限）的既有行为不变。
- 服务端日志只记 `{ event: 'ai_edit.model_error', code, runId }`。

| `AppError.code` | 文案键（`editor.*`，中英文都要有） |
|---|---|
| `insufficient_balance` | `aiErrInsufficientBalance` |
| `budget_exceeded` | `aiErrBudgetExceeded` |
| `consent_required` | `aiErrConsentRequired` |
| `eligibility_required` | `aiErrEligibilityRequired` |
| `data_level_forbidden` | `aiErrDataLevelForbidden` |
| `not_found`、`precondition_failed`、`forbidden` | `aiErrModelNotReady`（这类任务暂时没有可用的模型） |
| `conflict`、`idempotency_conflict` | `aiErrDuplicateRequest` |
| `rate_limited` | `aiErrRateLimited` |
| 其余（含 `validation_failed`、`external_unavailable`、`internal`、非 `AppError`） | `aiErrTryAgain` |

另两个不经映射表的键：`aiErrUnavailable`（§5.3）、`aiErrMissingRequestKey`（§7）。文案里不出现端点、供应商、模型的名字。

## 9. 页面含个人联系方式时的 `dataLevel`

`packages/core/src/data-level.ts` 只有级别运算，没有识别工具；识别规则在 `packages/ai-gateway/src/pii.ts`（邮箱、电话、微信号、带标签的姓名）。用它，保证“判级”和网关“脱敏”是同一套规则。

```ts
// apps/admin/src/editor/ai-data-level.ts
export function classifyAiEditDataLevel(input: { page: PageData; instruction: string }): 'INTERNAL' | 'PERSONAL'
```

- 对 `{ instruction, page: JSON.stringify(page) }` 调 `redactPiiPayload`，`map.count > 0` 即 `PERSONAL`，否则 `INTERNAL`；实现上写成 `maxDataLevel('INTERNAL', …)`。
- 下限是 `INTERNAL`：草稿没发布、指令是商户内部的话，不按 `PUBLIC`。这条路径不会产生 `RESTRICTED`。
- `createGatewayProposer` 的选项加 `dataLevel?: 'INTERNAL' | 'PERSONAL'`，默认 `'INTERNAL'`（锁定测试断言默认值，不能改）。`proposeAiEdit` 算出级别后经 `resolveAiProposer` 的第三个参数传入。
- `PERSONAL` 的后果：网关入模前脱敏、出模后还原（H1-14）；选的是境内端点时，同意书的 `data_levels` 必须含 `PERSONAL`，否则 `consent_required`。
- 为什么不一律按 `PERSONAL`：对检测不到个人数据的内容，网关脱敏也是空操作，保护上没有差别，却会让只同意了 `INTERNAL` 的商户用不了境内模型改站。

## 10. 缺口与最小补法

| 编号 | 缺口 | 第一批怎么办 | 彻底的补法 | 要不要迁移 |
|---|---|---|---|---|
| G-1 | 加迁移会撞锁定测试（72 / 65 的计数） | 不加迁移 | 所有者裁定后改 `migration-auditor` 的锁定测试，再做下面带“要”的几项 | — |
| G-2 | 全平台总闸在后台进程里读不到（没有平台角色，`PLATFORM_TOTAL` 行对商户不可见） | 快照里平台两项填“未在此处核对”的哨兵值，不拦截 | 平台任务汇总当日用量并同步成 LiteLLM 全局预算（R-079 原话）；若要在应用侧也拦，加一个商户可读的平台闸状态（平台表加行级安全，或只返回布尔的 `SECURITY DEFINER` 函数并锁定 `search_path`） | 应用侧拦截要 |
| G-3 | `model_spend_cap` 没有默认行，查不到即拒绝 | 失败关闭；测试自己造行；上线前由运营以平台角色插入 `PER_TENANT / '*'` 默认行（R-079：每租户每日 10 美元） | 迁移里预置默认行，补限速阈值列 | 要 |
| G-4 | R-080 的 `PENDING` 没落地：数据库防线在请求发出之后才生效，并发下上限可被小幅冲过 | 调用前查同键记录 + 事后唯一键兜底；竞态时不交付、不扣费、记告警 | `model_call.status` 加 `PENDING`，`idempotency_key` 改非空（R-081），网关加“发请求前登记”的钩子 | 要 |
| G-5 | 没有真实传输适配器 | 假传输；`getModelGateway` 恒为 `null` | `packages/adapters` 加 OpenAI 兼容的聊天补全客户端（`fetch` 注入、超时、错误映射、用量映射）；`packages/ai-gateway` 加按 `prompt_version.template` 渲染消息的 `LlmTransport` | 不要 |
| G-6 | `gateway_key` 没有任何写入方，`key_enc` 的加密格式没定 | 只读元数据做白名单；没有行即 `forbidden` | 定加密格式（写 ADR，过安全审查），开户编排经 LiteLLM `/key/generate` 发两把钥匙并入库，后台用 `FIELD_ENCRYPTION_KEY` 解 | 不要 |
| G-7 | `model_endpoint` 没有“支持结构化输出”一列 | 由评估结果推出（§3.1） | 需要更细时加列 | 加列要 |
| G-8 | `ModelCallRecord` 不分端点：主端点已产生用量又切到备用时，整笔记在最终端点名下（总额不差，归属略偏）；图片张数、视频秒数也不在记录里 | 接受，仅支持 `TEXT`；写进已知偏差 | 网关在记录里加分端点明细（加字段，不改已有字段），按端点各记一行 | 不要 |
| G-9 | 发起者国家恒为 `null`（会话里没有），受限类端点对成员发起的请求一律不过地区检查 | 接受：受限类在这条路径上只会改走备用或被拒 | 会话带上国家（A1），`createGatewayProposer` 透传 | 不要 |

另有三处文档与代码对不上，顺手记给主会话：`FRZ04-AUDIT-AND-DECISIONS.md` 第 95 行的“0207 默认行”不存在；`docs/ARCHITECTURE.md` §6 写“网关只读取 `.env` 里配置给产品的密钥”，与 J5-07“供应商密钥只在 LiteLLM 容器”不一致，应用侧应只持有虚拟密钥；资格复核日当天，网关按已到期算（`today < reviewDueDate`），库函数 `app_tenant_ai_eligible` 按仍有效算（`review_due_on >= current_date`），网关更严，不构成漏洞。

## 11. 分批

### 第一批（本任务，PGlite 加假传输可完整验收）

| 编号 | 内容 | 主要文件 |
|---|---|---|
| 1A | 纯装配：快照类型、`buildRuntimeContext`、`createStoreBackedGateway`、延迟扣费的 `WalletGate` | `packages/ai-gateway/src/runtime-assembly.ts` |
| 1B | SQL 存储：`loadSnapshot`、`recordCall` | `packages/db-repositories/src/model-gateway-store.ts` |
| 1C | 后台装配与环境变量判定；`getModelGateway` 保持同步、仍为 `null` | `apps/admin/src/server/model-gateway.ts` |
| 1D | 请求级幂等：`workflow_run` 登记、`proposeAiEdit`、前端请求键 | `ai-edit-run.ts`、`ai-propose.ts`、`actions.ts`、`ai-panel.tsx` |
| 1E | 错误脱敏与文案 | `ai-errors.ts`、`packages/i18n/messages/*.json` |
| 1F | 数据级别判定与提议器选项 | `ai-data-level.ts`、`ai-gateway-proposer.ts` |

第一批完成后的如实口径：“运行时装配、余额闸、落账、幂等已在 PGlite 上验证；真实模型未接入，`getModelGateway` 仍返回 `null`；未在真实 PostgreSQL 上验证”。任务可标 `passed`，功能点不标 `verified`。

### 后续（依赖所有者凭据或裁定）

| 编号 | 内容 | 依赖 |
|---|---|---|
| 2A | OpenAI 兼容客户端与提示词渲染传输（G-5），用假 `fetch` 测 | 无，可随时做 |
| 2B | 虚拟密钥的加密格式、发放与解密（G-6） | ADR 与安全审查；LiteLLM 实例 |
| 2C | 接通真实传输，`getModelGateway` 返回真实网关；在云主机上验“用错密钥被网关拒绝”等 H1 验收 | 所有者配置 `LITELLM_BASE_URL`、`FIELD_ENCRYPTION_KEY`、`ADAPTER_MODE=live` 与 LiteLLM 侧的供应商密钥，记入 `BLOCKERS.md` |
| 2D | 运营数据：端点、价目表发布、`STANDARD` 预设、保护性上限默认行、`site.patch` 的 `ACTIVE` 提示词、评估跑分 | 运营台或所有者执行的种子脚本 |
| 2E | 迁移类：G-2、G-3、G-4、G-7 | 所有者裁定改迁移计数的锁定测试（G-1） |
| 2F | 平台任务：`usage_record`、`cost_daily` 日汇总；悬挂 `RUNNING` 运行清扫；接 Lago 时的 `usage_event_outbox` | 工作进程（`worker` 入口） |
| 2G | 预估与冻结（A5-09、A5-10）、重放取回结果、分端点记账（G-8）、发起者国家（G-9） | 无 |
| 2H | 真库并发验证：同一租户并发扣费不透支、并发同键只成一笔 | 所有者云主机上的真实 PostgreSQL（PGlite 单会话串行，验不了并发） |

## 12. 第一批验收要点

测试约定：全量迁移的 PGlite（`@platform/db/testing` 的 `createTestDb()`）；造数据用库所有者连接切 `app_platform`（参考 `packages/db/tests/sql/0151_a5_wallet_ledger.sql` 发布价目表与充值入账的写法、`0200_h1_model_routing.sql` 造端点与同意书的写法）；被测代码只拿 `t.db`。建议数据库相关的验收放 `apps/admin/tests/`（`packages/db-repositories` 的测试脚本固定了 `PLATFORM_DB_ONLY_RANGE=0001-0006`，只有基线表）；纯装配的放 `packages/ai-gateway/tests/`。假传输自己写，记录每次收到的请求。

一个能跑通的最小场景要造：租户与在任成员；一个开放类端点与一个境内端点；已发布且已生效的价目表及两条价目；`STANDARD` 预设的 `SITE_EDIT_ASSISTANT` 行；`PER_TENANT / '*'` 的保护性上限；`site.patch` 的 `ACTIVE` 提示词；两个端点在该类别上 `PASSED` 的评估；两把 `ACTIVE` 的虚拟密钥并把端点挂进白名单；美元钱包并入账一笔充值。

### A. 装配与路由

1. 最小场景下 `invoke` 成功：假传输被调一次，`endpointKey` 是预设的主端点，`promptVersion` 是 `site.patch@<版本>`，`virtualKeyId` 是对应 `scope` 的 `external_key_id`。
2. 本租户有 `model_choice` 时用它，没有时用 `STANDARD` 预设；两处都没有抛 `not_found`。任务键不在映射表里抛 `not_found`。以上传输 0 调用。
3. 逐项拿掉一样运营数据，各自失败关闭且传输 0 调用、不产生 `model_call`、余额不变：没有生效价目表（`not_found`）；主端点没有价目（`not_found`）；没有保护性上限行（`budget_exceeded`）；没有 `ACTIVE` 提示词（`precondition_failed`）；端点在该类别没有通过的评估而请求带 `outputSchema`（`precondition_failed`）；对应 `scope` 没有 `ACTIVE` 的虚拟密钥或端点不在白名单（`forbidden`）；端点 `enabled = false`（`precondition_failed`）。
4. 同意书：境内端点加 `INTERNAL` 数据，没有同意书抛 `consent_required`；同意书的 `data_levels` 只有 `INTERNAL` 时，`INTERNAL` 请求通过、`PERSONAL` 请求抛 `consent_required`；撤回后下一次请求即被拒（不缓存）。
5. 资格：受限类端点，没有资格记录、`INELIGIBLE`、复核日已到，都抛 `eligibility_required`。
6. 保护性上限：当日 `model_call.cost_micros` 之和达到上限抛 `budget_exceeded`；本租户的单独上限整行取代默认行；任务键级的上限独立生效。
7. 租户 `SUSPENDED` 抛 `forbidden`；`modality` 为 `IMAGE` 或 `VIDEO` 抛 `not_implemented`。传输 0 调用。
8. 全程只用 `asTenant`：给 `db` 包一层，`asPlatform / asSystem / asPublic / asAuth` 一被调用就让测试失败。

### B. 余额与落账

9. 成功一次后：`model_call` 恰一行（`status = 'OK'`、`cost_micros` 等于按价目原价算出的值、`input_tokens` 含缓存、`initiator_kind = 'MEMBER'`、`initiator_id` 是会话用户、`idempotency_key` 等于请求的键）；`usage_charge` 恰一行（`cost_micros`、`price_micros`、`markup_bps`、`price_list_id`、`price_item_id`、`model_call_id` 都对得上，`price_micros` 等于 `applyMarkup(cost)`）；`wallet_ledger` 多一条 USAGE，`balance_gate.available_micros` 恰好减少 `amount_micros`；返回的 `costMicrosUsd` 等于 `price_micros`。
10. 表里没有提示词、回复、指令、页面正文：对 `model_call`、`usage_charge`、`workflow_run` 的全部列搜测试用的标记串，搜不到。
11. 没有钱包、或可用余额为 0：`insufficient_balance`，传输 0 调用，不产生任何行。
12. 余额大于 0 但不够这一笔：抛 `insufficient_balance`，不返回模型输出；`usage_charge` 与流水没有新增、余额不变；`model_call` 有一行且 `error_code = 'insufficient_balance'`，其 `cost_micros` 计入当日用量。
13. 非美元钱包：有汇率时 `amount_micros = ceil(price_micros × rate)`，`fx_rate_id`、`fx_rate` 填上；没有汇率时 `precondition_failed`，传输 0 调用。
14. 结构化输出三次都不合格：抛 `validation_failed`；`model_call` 一行 `ERROR`，三次的用量照实记一笔 `usage_charge`。
15. 主端点抛错切备用成功：`status = 'FALLBACK_OK'`，价目取备用端点。
16. 传输直接抛错且没有用量：`model_call` 一行 `ERROR`、`cost_micros = 0`，没有 `usage_charge`，余额不变。
17. 同一个模型调用键第二次 `invoke`：抛 `idempotency_conflict`，传输 0 调用，各表行数与余额不变。
18. 直接调两次 `recordCall`（同一条记录）：第二次抛 `idempotency_conflict`，只有一笔扣费。

### C. 租户隔离

19. 两个租户各自最小场景：甲的会话 `invoke` 后，乙的 `model_call`、`usage_charge`、`wallet_ledger`、`balance_gate`、`workflow_run` 没有任何变化。
20. 乙有同意书、资格、单独上限、`model_choice`、虚拟密钥，甲没有：甲的请求读不到乙的任何一样（分别表现为 `consent_required`、`eligibility_required`、用默认上限、用预设、`forbidden`）。
21. 甲乙用同一个幂等键互不影响（唯一性只在租户内）。
22. 会话用户不是该租户的在任成员：`invoke` 被拒，传输 0 调用。

### D. 请求级幂等（`proposeAiEdit`，注入 `createSessionModelGateway` 加假传输）

23. 带合法请求键的一次调用：`workflow_run` 一行（`workflow_key = 'W3_SITE_AI_EDIT'`、`priority_class = 'INTERACTIVE'`、结束后 `SUCCEEDED` 且 `finished_at` 非空、`cost_micros` 等于该次 `model_call.cost_micros`）；`model_call.run_id` 指向它，`model_call.idempotency_key` 是 `wf:<runId>:propose`。
24. 同一请求键再调一次（串行，以及用 `Promise.all` 同时发两次）：假传输总共只被调一次，只有一笔 `usage_charge`，第二次的结果是 `{ ok: false, issues: [中英文对应的 aiErrDuplicateRequest] }`。
25. 换一个请求键：正常再调一次、再扣一次。
26. 有网关而请求键缺失或不是 UUID：返回 `aiErrMissingRequestKey`，不登记、不调模型。
27. 模型路径失败（例如余额不足）：`workflow_run` 记 `FAILED`，`error` 只是错误码。
28. 没有网关：`allowSandbox = true` 时走沙盒提议器（`sandbox: true`，带提示），不写 `workflow_run`；`allowSandbox = false` 时返回 `aiErrUnavailable`，沙盒提议器不被调用。
29. `trigger_info`、`input` 里只有编号与来源，没有指令与页面内容。

### E. 错误脱敏

30. 对映射表每个错误码：网关抛带端点键与供应商名的 `AppError`（如 `new AppError('not_found', 'model endpoint not found: deepseek-chat-cn')`），`proposeAiEdit` 返回的 `issues` 正好是对应文案，中英文各验一次；序列化后的整个返回值里搜不到该端点键、供应商名与 `details` 里的标记串。
31. 抛非 `AppError`（普通 `Error`，消息里带内部信息）：返回 `aiErrTryAgain`，搜不到原消息。
32. 新增文案键中英文都存在、非空、互不相同。

### F. 数据级别

33. `classifyAiEditDataLevel`：页面与指令都没有联系方式得 `INTERNAL`；页面里有邮箱、指令里有手机号、页面里有带标签的微信号，各得 `PERSONAL`；不改入参。
34. `createGatewayProposer(gateway, { dataLevel: 'PERSONAL' })` 的请求 `dataLevel` 为 `PERSONAL`；不传仍为 `INTERNAL`（既有锁定测试继续通过）。
35. 端到端：页面里有一个邮箱，经 `proposeAiEdit` 走真实的 `createModelGateway` 加假传输，假传输收到的 `variables` 里搜不到该邮箱明文；假传输在输出里带回占位符，最终预览数据里还原成原邮箱；`model_call.data_level = 'PERSONAL'`。

### G. 入口与不回归

36. `getModelGateway(session)` 同步返回；环境变量缺任何一个时为 `null`。`readModelGatewayEnv` 对三个变量各缺一个、`ADAPTER_MODE` 不是 `live`、地址不是 `https`、地址带口令，都返回 `ok: false` 并列出原因；齐全时 `ok: true`。
37. 既有锁定测试全部照旧通过：`apps/admin/tests/c3-puck-d-*.test.ts`、`packages/ai-gateway/tests/*`、`packages/db-repositories/tests/*`、`packages/migration-auditor/tests/*`。迁移目录没有新增文件。

## 13. 备选方案与否决理由

| 备选 | 否决理由 |
|---|---|
| 直接用 `packages/adapters` 的内存钱包与 `packages/orchestration` 的硬编码端点 | 余额与扣费不在库里，重启即丢，也不分租户落账；属于把沙盒写成真实集成 |
| `charge()` 里立刻写 `usage_charge` | 拿不到用量与原价，过不了表上的约束；与调用记录分两个事务，会出现“扣了钱没有记录” |
| 只靠 `usage_charge` 的唯一键防重复扣费 | 重放时模型照跑，只是第二次不扣：等于同一个键可以无限次免费调模型 |
| 用冻结（`hold`）做请求登记 | 冻结按预估占用余额、有结算上限；单次调用按约定走即时扣费，引入预估会改变“余额大于 0 即可调用”的现有口径，放到后续与 A5-09 一起做 |
| 用 `ai_edit_request` 做请求登记 | 没有幂等键列（要迁移）；给出方案后要求 `endpoint_id` 与 `prompt_version_id` 非空，牵出 C4 的整套流程 |
| 现在就加迁移实现 `PENDING` 与默认上限 | 撞锁定的迁移计数测试，需所有者裁定；不该卡住本任务 |
| 运行时代码全放 `apps/admin` | 工作进程（询盘处理）、买家端（站点客服）以后要用同一套装配，届时得再搬一次 |
| SQL 写进 `packages/ai-gateway` | 网关包现在不依赖数据库，现有测试都不连库；SQL 归到既有的持久化桥接层更一致 |
| 修改网关：记录里加分端点明细、加调用前钩子 | 是 G-4、G-8 的正解，但要动锁定测试覆盖的文件，且离不开 `PENDING` 迁移；第一批用外层包装达到同样的拒绝效果 |
| 一律按 `PERSONAL` | 见 §9 末条 |
| 后台进程用 LiteLLM 主密钥或平台级密钥 | 绕过每租户白名单与每把钥匙的预算（H1-23、H1-15），主密钥泄露即全平台 |

## 14. 风险、假设与未验证项

- **A-1（假设，请评审确认）**：端点在某任务类别最近一次评估 `PASSED`，即视为可在该类别稳定输出结构化结果。若所有者认为评估集不覆盖结构化输出，需按 G-7 加列。
- **A-2（假设）**：LiteLLM 里的模型别名等于 `model_endpoint.key`，与 `gateway_key.allowed_endpoint_keys` 的写法一致。第二批对着真实实例确认。
- **R-1 余额穿透**：余额极小的租户每次调用都会让平台垫付一次成本而拿不到结果；垫付总量受每租户每日上限约束（默认 10 美元），且每次都有 `model_call` 记录可追。预估与冻结上线后消除。
- **R-2 全平台总闸**：第一、二批在应用侧都不拦全平台合计，依赖 LiteLLM 全局预算；LiteLLM 未配置全局预算前不要对外开放真实模型。
- **R-3 上限的并发窗口**：并发请求可能同时通过上限检查，超出幅度不超过并发数乘以单次成本。`PENDING` 落地后收紧。
- **R-4 提交结果不明**：T2 遇到 `CommitOutcomeUnknownError` 时不知道是否已扣费，按失败返回；可按模型调用键事后核对。
- **R-5 `model_call` 可被租户角色改删**：基线授权如此（不是只增不改表），它又是保护性上限的汇总依据。本任务不动，建议在 2E 一并裁定是否收回 `app_user` 的删权限。
- **未验证**：本设计的所有 SQL 与 RLS 判断未执行过；真实 PostgreSQL、并发、真实 LiteLLM 均未验证。

## 15. 执行分工

1. `test-author`：按 §12 写锁定测试（先于实现），锁定清单写进 `.eng/test-locks/`。
2. `spec-implementer`：按 1A → 1B → 1C → 1D → 1E → 1F 实现，不改测试。
3. `security-reviewer`：预审（涉及行级安全、租户隔离、钱包、密钥环境变量）。
4. 主会话：`BLOCKERS.md` 登记 2C 所需凭据与 G-1 的裁定请求；用 `task add` 登记后续任务（2A–2H）；登记 `XR-FU-C3-PUCK-D-GW` 交叉评审。
