// FU-C3-PUCK-D-GW 1A：按请求装配的模型网关运行时（规格 docs/engineering/FU-C3-PUCK-D-GW-SPEC.md §2.3、§3、§3.1、§3.2、§4）。
// 纯装配层：快照 → GatewayRuntimeContext；不依赖数据库。快照与落账由注入的 GatewayRuntimeStore 提供。

import { AppError, type DataLevel, type Modality, type ModelGateway, type ModelRequest, type WalletGate } from '@platform/core'
import { createModelGateway } from './gateway.ts'
import type {
  CnProcessingConsentSnapshot,
  EligibilityStatus,
  EndpointCategory,
  GatewayRuntimeContext,
  LlmTransport,
  ModelCallRecord,
  ModelEndpointDef,
  ProviderPolicyDef,
  SpendProtectionSnapshot,
  TenantGatewayKeys,
  TenantProviderEligibility,
} from './types.ts'

/** 任务键 → 任务类别（model_choice.task_category）。第一批只有 site.patch。 */
export const TASK_CATEGORY_BY_TASK_KEY: Readonly<Record<string, string>> = Object.freeze({ 'site.patch': 'SITE_EDIT_ASSISTANT' })

/** 全平台总闸在后台进程里读不到（G-2）：填哨兵值，不拦截 */
export const PLATFORM_CAP_NOT_EVALUATED = Number.MAX_SAFE_INTEGER

export interface RuntimeEndpointRow {
  id: string
  key: string
  provider: string
  model: string
  restrictionClass: string
  dataRegion: string
  modalities: string[]
  contextWindowTokens: number | null
  enabled: boolean
  trainsOnData: boolean | null
  retentionDays: number | null
  zeroRetentionEnabled: boolean | null
  price: {
    priceItemId: string
    unit: 'TOKEN' | 'IMAGE' | 'VIDEO_SECOND'
    inputCostPerMtokMicros: number | null
    outputCostPerMtokMicros: number | null
    cachedCostPerMtokMicros: number | null
    unitCostMicros: number | null
  } | null
  evaluation: { passed: boolean; score: number; threshold: number } | null
}

export interface GatewayRuntimeSnapshot {
  tenantId: string
  todayUtc: string
  loadedAt: string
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

const CATEGORY_BY_RESTRICTION: Readonly<Record<string, EndpointCategory>> = {
  OPEN: 'OPEN_OFFSHORE',
  CN_HOSTED: 'CN_DIRECT',
  RESTRICTED_VENDOR: 'RESTRICTED',
}

function mapEndpoint(row: RuntimeEndpointRow, taskKey: string, modality?: Modality): ModelEndpointDef | null {
  const category = CATEGORY_BY_RESTRICTION[row.restrictionClass]
  if (category === undefined || row.price === null) return null
  const price = row.price
  const perUnit = price.unit === 'IMAGE' || price.unit === 'VIDEO_SECOND'
  // FU-C3-PUCK-D-GW-2G §2：按次计价的端点不接文本、看图请求，否则按 token 计价为 0，等于免费调用
  if (perUnit && (modality === 'TEXT' || modality === 'VISION')) return null
  const input = perUnit ? 0 : (price.inputCostPerMtokMicros ?? 0)
  const output = perUnit ? 0 : (price.outputCostPerMtokMicros ?? 0)
  const cached = perUnit ? 0 : (price.cachedCostPerMtokMicros ?? input)
  return {
    key: row.key,
    provider: row.provider,
    model: row.model,
    category,
    dataRegion: row.dataRegion,
    modalities: row.modalities as readonly Modality[],
    contextWindow: row.contextWindowTokens ?? 0,
    inputPricePerMillionMicros: input,
    outputPricePerMillionMicros: output,
    cachedPricePerMillionMicros: cached,
    ...(perUnit ? { unitPriceMicrosUsd: price.unitCostMicros ?? 0 } : {}),
    supportsStructuredOutput: row.evaluation?.passed === true,
    enabled: row.enabled,
    ...(row.evaluation !== null ? { evalScores: { [taskKey]: row.evaluation.score } } : {}),
    terms: {
      usedForTraining: row.trainsOnData ?? true,
      zeroRetentionEnabled: row.zeroRetentionEnabled ?? false,
      retentionDays: row.retentionDays ?? Number.MAX_SAFE_INTEGER,
    },
  }
}

function buildGatewayKeys(snapshot: GatewayRuntimeSnapshot): TenantGatewayKeys {
  const active = (scope: 'CN' | 'OVERSEAS') => snapshot.gatewayKeys.find((k) => k.scope === scope && k.status === 'ACTIVE')
  const cn = active('CN')
  const os = active('OVERSEAS')
  return {
    cnKeyId: cn?.externalKeyId ?? '',
    cnAllowedEndpoints: new Set(cn?.allowedEndpointKeys ?? []),
    offshoreKeyId: os?.externalKeyId ?? '',
    offshoreAllowedEndpoints: new Set(os?.allowedEndpointKeys ?? []),
  }
}

/** 快照 → 网关运行时上下文（每次请求新建一份，不跨请求缓存） */
export function buildRuntimeContext(
  snapshot: GatewayRuntimeSnapshot,
  request: Pick<ModelRequest, 'taskKey' | 'dataLevel'> & { readonly modality?: Modality },
  parts: { transport: LlmTransport; walletGate: WalletGate; onCallRecorded: (r: ModelCallRecord) => Promise<void> },
): GatewayRuntimeContext {
  const endpoints = new Map<string, ModelEndpointDef>()
  if (snapshot.priceList !== null) {
    for (const row of snapshot.endpoints) {
      const def = mapEndpoint(row, request.taskKey, request.modality)
      if (def !== null) endpoints.set(def.key, def)
    }
  }

  const providerPolicies = new Map<string, ProviderPolicyDef>()
  for (const p of snapshot.providerPolicies) {
    providerPolicies.set(p.provider, {
      provider: p.provider,
      supportedCountries: p.supportedCountries,
      checksIncorporationCountry: p.criteria.includes('ENTITY_LOCATION'),
      checksBeneficialOwnerCountry: p.criteria.includes('OWNERSHIP_CONTROL'),
    })
  }

  const eligibilities = new Map<string, TenantProviderEligibility>()
  for (const e of snapshot.eligibilities) {
    eligibilities.set(e.provider, { provider: e.provider, status: e.status as EligibilityStatus, reviewDueDate: e.reviewDueOn })
  }

  // 网关的同意书快照没有数据级别这一维：本次请求的级别不在同意范围内时按没有同意书处理
  const consent = snapshot.cnConsent
  const cnConsent: CnProcessingConsentSnapshot | null =
    consent !== null && consent.dataLevels.includes(request.dataLevel as DataLevel)
      ? { active: true, signedByOwnerId: consent.signedBy, version: consent.docVersion, providers: consent.providers }
      : null

  const choice = snapshot.choice
  const spend = snapshot.spend
  let spendProtection: SpendProtectionSnapshot | null = null
  if (spend.tenantCapMicros !== null) {
    spendProtection = {
      tenantDailyCapMicrosUsd: spend.tenantCapMicros,
      tenantSpentTodayMicrosUsd: spend.tenantSpentMicros,
      platformDailyCapMicrosUsd: PLATFORM_CAP_NOT_EVALUATED,
      platformSpentTodayMicrosUsd: 0,
      ...(spend.taskCapMicros !== null ? { taskDailyCapMicrosUsd: spend.taskCapMicros, taskSpentTodayMicrosUsd: spend.taskSpentMicros } : {}),
    }
  }

  const promptVersion = snapshot.promptVersion

  return {
    tenantId: snapshot.tenantId,
    today: snapshot.todayUtc,
    ...(snapshot.priceList !== null ? { markupBps: snapshot.priceList.markupBps } : {}),
    choiceForTask: () => (choice === null ? null : { primaryEndpointKey: choice.primaryEndpointKey, fallbackEndpointKey: choice.fallbackEndpointKey }),
    promptVersionForTask: () => {
      if (promptVersion === null) throw new AppError('precondition_failed', 'no active prompt version')
      return `${promptVersion.promptKey}@${promptVersion.version}`
    },
    endpoints,
    providerPolicies,
    eligibilities,
    cnConsent,
    gatewayKeys: buildGatewayKeys(snapshot),
    spendProtection,
    walletGate: parts.walletGate,
    transport: parts.transport,
    onCallRecorded: parts.onCallRecorded,
  }
}

/** 每次 invoke 新建的延迟扣费闸：charge 只登记，真正落账在 onCallRecorded 里与调用记录同事务（§4） */
function createDeferredWalletGate(snapshot: GatewayRuntimeSnapshot): {
  gate: WalletGate
  pending: () => { costMicrosUsd: number; idempotencyKey: string } | null
} {
  let pending: { costMicrosUsd: number; idempotencyKey: string } | null = null
  const notImplemented = (): never => {
    throw new AppError('not_implemented', 'hold/settle/release are not supported for single model calls')
  }
  return {
    pending: () => pending,
    gate: {
      available: async () => (snapshot.wallet === null ? null : { availableMicros: snapshot.wallet.availableMicros, currency: snapshot.wallet.currency }),
      charge: async (input) => {
        pending = { costMicrosUsd: input.costMicrosUsd, idempotencyKey: input.idempotencyKey }
      },
      hold: async () => notImplemented(),
      settle: async () => notImplemented(),
      release: async () => notImplemented(),
    },
  }
}

const SUPPORTED_MODALITIES: ReadonlySet<Modality> = new Set<Modality>(['TEXT', 'VISION'])

/** 按请求装配的 ModelGateway：每次 invoke 读新快照，前置拒绝后交给 createModelGateway */
/** 成功的调用必须回报用量：输入、输出 token 与计量单位全为 0 时当作上游错误，免得结果被免费交付、保护性上限永不触发 */
function requireUsage(transport: LlmTransport): LlmTransport {
  return {
    async complete(req) {
      const res = await transport.complete(req)
      const u = res?.usage
      const units = typeof u?.units === 'number' && u.units > 0 ? u.units : 0
      if (!u || !(u.inputTokens > 0 || u.outputTokens > 0 || units > 0)) {
        throw new AppError('external_unavailable', 'model call returned no usage')
      }
      return res
    },
  }
}

export function createStoreBackedGateway(deps: { store: GatewayRuntimeStore | (() => Promise<GatewayRuntimeStore>); transport: LlmTransport }): ModelGateway {
  return {
    async invoke<T = unknown>(request: ModelRequest) {
      const key = request.idempotencyKey
      if (typeof key !== 'string' || key.length < 1 || key.length > 200) {
        throw new AppError('invalid_input', 'idempotencyKey must be 1-200 characters')
      }
      const store = typeof deps.store === 'function' ? await deps.store() : deps.store
      const taskCategory = TASK_CATEGORY_BY_TASK_KEY[request.taskKey] ?? null
      const snapshot = await store.loadSnapshot({ taskKey: request.taskKey, taskCategory, idempotencyKey: key })

      if (snapshot.tenantStatus === 'SUSPENDED' || snapshot.tenantStatus === 'CLOSED') {
        throw new AppError('forbidden', 'tenant is not active')
      }
      if (snapshot.duplicateCall) {
        throw new AppError('idempotency_conflict', 'model call idempotency key already used')
      }
      if (snapshot.wallet !== null && snapshot.wallet.currency !== 'USD' && snapshot.wallet.fxRateId === null) {
        throw new AppError('precondition_failed', 'no fx rate for wallet currency')
      }
      if (!SUPPORTED_MODALITIES.has(request.modality)) {
        throw new AppError('not_implemented', 'modality is not supported yet')
      }

      const wallet = createDeferredWalletGate(snapshot)
      const ctx = buildRuntimeContext(snapshot, request, {
        transport: requireUsage(deps.transport),
        walletGate: wallet.gate,
        onCallRecorded: async (record) => {
          const pending = wallet.pending()
          if (pending !== null && pending.costMicrosUsd !== record.chargedMicrosUsd) {
            throw new AppError('internal', 'charge amount does not match call record')
          }
          await store.recordCall({ record, snapshot })
        },
      })
      return createModelGateway(ctx).invoke<T>(request)
    },
  }
}
