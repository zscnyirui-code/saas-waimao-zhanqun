// PKG-36（H1-12/17/19/22/24 + I5-15）：模型网关单请求超时与流式输出、DeepSeek 错峰与受限供应商 Batch 半价通道、标准/高质量预设、新模型三步上架准入与境内处理同意书持久化台账。

import { randomUUID } from 'node:crypto'
import {
  AppError,
  type AuditSink,
  applyMarkup,
  type DataLevel,
  forbidsThirdPartyModel,
  isDataLevel,
  MARKUP_BPS_DEFAULT,
  mulDiv,
  requiresCnConsent,
  SYSTEM_ACTOR,
  safeInt,
  tokenCostMicros,
  type WalletGate,
} from '@platform/core'
import type { ModelEndpointDef } from './types.ts'

export type TaskCategoryPreset = 'INTAKE_EXTRACT' | 'SITE_GENERATION' | 'SITE_PATCH' | 'TRANSLATION' | 'INQUIRY_REPLY' | 'BUYER_CHAT' | 'SOCIAL_COPY'

export interface StreamChunkEvent {
  readonly index: number
  readonly deltaText: string
  readonly done: boolean
}

export interface BatchModelJobRecord {
  readonly batchId: string
  readonly tenantId: string
  readonly endpointKey: string
  readonly itemCount: number
  readonly scheduledWindow: 'IMMEDIATE_BATCH_50PCT_DISCOUNT' | 'DEEPSEEK_OFFPEAK_UTC_1630_0030'
  readonly estimatedDiscountedMicrosUsd: number
  readonly status: 'QUEUED' | 'COMPLETED'
}

export interface CnConsentLedgerRecord {
  readonly tenantId: string
  readonly ownerUserId: string
  readonly version: string
  readonly coveredProviders: readonly string[]
  readonly status: 'SIGNED_ACTIVE' | 'REVOKED'
  readonly updatedAtIso: string
}

export interface GatewayAdvancedRuntimeSuite {
  // H1-17 超时中断（AbortController / timeoutMs）与流式分块输出（首 token 前故障自动切换备用端点）
  invokeStreamingWithTimeout(input: {
    readonly tenantId: string
    readonly primaryEndpoint: ModelEndpointDef
    readonly fallbackEndpoint?: ModelEndpointDef | null
    readonly timeoutMs: number
    readonly walletGate: WalletGate
    readonly idempotencyKey: string
    readonly streamTransport: (endpoint: ModelEndpointDef, signal: AbortSignal) => AsyncIterable<string>
  }): Promise<{
    readonly fullText: string
    readonly chunks: readonly StreamChunkEvent[]
    readonly usedEndpointKey: string
    readonly usedFallback: boolean
    readonly chargedMicrosUsd: number
  }>

  // H1-19 非紧急任务 DeepSeek 错峰调度（UTC 16:30–00:30）与受限供应商 Batch API 半价通道
  scheduleCostOptimizedBatchJob(input: {
    readonly tenantId: string
    readonly endpoint: ModelEndpointDef
    readonly itemCount: number
    readonly avgInputTokensPerItem: number
    readonly avgOutputTokensPerItem: number
    readonly currentUtcIso: string
    readonly urgent?: boolean
  }): BatchModelJobRecord

  // H1-12 标准 / 高质量一键预设与 7 大任务类别模型映射 + H1-24 新模型“登记 -> 评估集达标 -> 填价目”三步上架门禁
  applyTenantModelPreset(tenantId: string, preset: 'STANDARD_VALUE' | 'HIGH_QUALITY'): Readonly<Record<TaskCategoryPreset, string>>
  registerCandidateModelForOnboarding(input: { readonly key: string; readonly provider: string; readonly model: string; readonly dataRegion: string }): {
    readonly key: string
    readonly stage: 'REGISTERED'
  }
  recordCandidateModelEvalScore(input: { readonly key: string; readonly benchmarkScore: number; readonly minRequiredScore?: number }): {
    readonly key: string
    readonly evalPassed: boolean
  }
  publishOnboardedModelWithPricing(input: {
    readonly key: string
    readonly inputPricePerMillionMicros: number
    readonly outputPricePerMillionMicros: number
  }): { readonly key: string; readonly liveForMerchants: true }

  // H1-22 / I5-15 所有者境内处理同意书签署/撤回持久化台账 + 商户站点隐私说明在用模型供应商与数据所在地动态清单
  signCnDataProcessingConsent(input: {
    readonly tenantId: string
    readonly ownerUserId: string
    readonly version: string
    readonly coveredProviders: readonly string[]
  }): CnConsentLedgerRecord
  revokeCnDataProcessingConsent(tenantId: string, ownerUserId: string): CnConsentLedgerRecord
  assertCnRoutingAllowedByLedger(input: { readonly tenantId: string; readonly provider: string; readonly dataLevel: DataLevel }): void
  buildStorefrontPrivacyVendorDisclosure(input: {
    readonly tenantId: string
    readonly activeEndpoints: readonly Pick<ModelEndpointDef, 'provider' | 'dataRegion'>[]
  }): readonly { readonly provider: string; readonly dataRegion: string }[]
}

const DEFAULT_MIN_ONBOARDING_SCORE = 80

const STANDARD_VALUE_PRESET: Readonly<Record<TaskCategoryPreset, string>> = Object.freeze({
  INTAKE_EXTRACT: 'qwen_plus_intl_sg',
  SITE_GENERATION: 'qwen_plus_intl_sg',
  SITE_PATCH: 'qwen_turbo_intl_sg',
  TRANSLATION: 'qwen_plus_intl_sg',
  INQUIRY_REPLY: 'qwen_plus_intl_sg',
  BUYER_CHAT: 'qwen_turbo_intl_sg',
  SOCIAL_COPY: 'qwen_plus_intl_sg',
})

const HIGH_QUALITY_PRESET: Readonly<Record<TaskCategoryPreset, string>> = Object.freeze({
  INTAKE_EXTRACT: 'qwen_max_intl_sg',
  SITE_GENERATION: 'claude_sonnet_us',
  SITE_PATCH: 'qwen_max_intl_sg',
  TRANSLATION: 'qwen_max_intl_sg',
  INQUIRY_REPLY: 'claude_sonnet_us',
  BUYER_CHAT: 'qwen_plus_intl_sg',
  SOCIAL_COPY: 'claude_sonnet_us',
})

interface CandidateModelOnboardingState {
  readonly key: string
  readonly provider: string
  readonly model: string
  readonly dataRegion: string
  evalQualified: boolean
  liveForMerchants: boolean
  inputPricePerMillionMicros: number | null
  outputPricePerMillionMicros: number | null
}

function assertNonEmptyText(value: string, fieldName: string): string {
  const trimmed = value.trim()
  if (trimmed.length === 0) {
    throw new AppError('invalid_input', `${fieldName} must not be empty`)
  }
  return trimmed
}

class PreFirstChunkError extends Error {
  readonly causeError: unknown

  constructor(causeError: unknown) {
    super('stream failed before first chunk')
    this.causeError = causeError
  }
}

async function collectEndpointDeltasWithTimeout(
  endpoint: ModelEndpointDef,
  timeoutMs: number,
  streamTransport: (ep: ModelEndpointDef, signal: AbortSignal) => AsyncIterable<string>,
): Promise<readonly string[]> {
  const controller = new AbortController()
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined

  const abortRacePromise = new Promise<never>((_resolve, reject) => {
    timeoutHandle = setTimeout(() => {
      const timeoutErr = new AppError('external_unavailable', `stream timed out after ${timeoutMs}ms on ${endpoint.key}`)
      controller.abort(timeoutErr)
      reject(timeoutErr)
    }, timeoutMs)
  })

  const deltas: string[] = []
  let iterator: AsyncIterator<string> | null = null

  try {
    const iterable = streamTransport(endpoint, controller.signal)
    iterator = iterable[Symbol.asyncIterator]()

    while (true) {
      const step = await Promise.race([iterator.next(), abortRacePromise])
      if (step.done) {
        break
      }
      deltas.push(step.value)
    }
    return deltas
  } catch (err) {
    if (deltas.length === 0) {
      throw new PreFirstChunkError(err)
    }
    throw err instanceof AppError ? err : new AppError('external_unavailable', `stream interrupted mid-response on ${endpoint.key}`)
  } finally {
    if (timeoutHandle !== undefined) {
      clearTimeout(timeoutHandle)
    }
    if (controller.signal.aborted && iterator?.return) {
      void iterator.return().catch(() => undefined)
    }
  }
}

function estimateStreamingChargeMicros(endpoint: ModelEndpointDef, deltas: readonly string[], fullText: string): number {
  const estimatedInputUnits = Math.max(1, deltas.length * 8)
  const estimatedOutputUnits = Math.max(1, Math.ceil(Math.max(1, fullText.length) / 4))
  const rawMicros = safeInt(
    tokenCostMicros(estimatedInputUnits, endpoint.inputPricePerMillionMicros) + tokenCostMicros(estimatedOutputUnits, endpoint.outputPricePerMillionMicros),
    'streamRawCostMicros',
  )
  const markedUp = applyMarkup(rawMicros, MARKUP_BPS_DEFAULT)
  return Math.max(1, markedUp)
}

export function createGatewayAdvancedRuntimeSuite(opts?: { readonly audit?: AuditSink; readonly now?: () => Date }): GatewayAdvancedRuntimeSuite {
  const nowFn = opts?.now ?? (() => new Date())
  const tenantPresets = new Map<string, Readonly<Record<TaskCategoryPreset, string>>>()
  const onboardingModels = new Map<string, CandidateModelOnboardingState>()
  const cnConsentLedger = new Map<string, CnConsentLedgerRecord>()

  return {
    async invokeStreamingWithTimeout(input) {
      const tenantId = assertNonEmptyText(input.tenantId, 'tenantId')
      const idempotencyKey = assertNonEmptyText(input.idempotencyKey, 'idempotencyKey')
      if (!Number.isFinite(input.timeoutMs) || input.timeoutMs <= 0) {
        throw new AppError('invalid_input', 'timeoutMs must be a positive number')
      }

      const balance = await input.walletGate.available()
      if (balance === null || !Number.isSafeInteger(balance.availableMicros) || balance.availableMicros <= 0) {
        throw new AppError('insufficient_balance', 'wallet balance is insufficient')
      }

      let activeEndpoint = input.primaryEndpoint
      let usedFallback = false
      let rawDeltas: readonly string[]

      try {
        rawDeltas = await collectEndpointDeltasWithTimeout(input.primaryEndpoint, input.timeoutMs, input.streamTransport)
      } catch (primaryFailure) {
        if (primaryFailure instanceof PreFirstChunkError && input.fallbackEndpoint) {
          activeEndpoint = input.fallbackEndpoint
          usedFallback = true
          try {
            rawDeltas = await collectEndpointDeltasWithTimeout(activeEndpoint, input.timeoutMs, input.streamTransport)
          } catch (fallbackFailure) {
            const unwrapped = fallbackFailure instanceof PreFirstChunkError ? fallbackFailure.causeError : fallbackFailure
            throw unwrapped instanceof AppError
              ? unwrapped
              : new AppError('external_unavailable', `both primary and fallback stream endpoints failed (${activeEndpoint.key})`)
          }
        } else {
          const unwrapped = primaryFailure instanceof PreFirstChunkError ? primaryFailure.causeError : primaryFailure
          throw unwrapped instanceof AppError
            ? unwrapped
            : new AppError('external_unavailable', `stream endpoint ${input.primaryEndpoint.key} failed before completion`)
        }
      }

      const fullText = rawDeltas.join('')
      const chunks: StreamChunkEvent[] = rawDeltas.map((deltaText, idx) => ({
        index: idx,
        deltaText,
        done: false,
      }))
      chunks.push({
        index: rawDeltas.length,
        deltaText: '',
        done: true,
      })

      const chargedMicrosUsd = estimateStreamingChargeMicros(activeEndpoint, rawDeltas, fullText)
      await input.walletGate.charge({
        taskKey: 'gateway.stream',
        costMicrosUsd: chargedMicrosUsd,
        idempotencyKey,
        meta: {
          tenantId,
          endpointKey: activeEndpoint.key,
          usedFallback,
          chunkCount: chunks.length,
        },
      })

      if (opts?.audit) {
        await opts.audit.record({
          tenantId,
          actor: SYSTEM_ACTOR,
          action: 'gateway.stream_completed',
          targetType: 'MODEL_ENDPOINT',
          targetId: activeEndpoint.key,
          metadata: {
            usedFallback,
            chunkCount: chunks.length,
            chargedMicrosUsd,
          },
        })
      }

      return {
        fullText,
        chunks,
        usedEndpointKey: activeEndpoint.key,
        usedFallback,
        chargedMicrosUsd,
      }
    },

    scheduleCostOptimizedBatchJob(input) {
      const tenantId = assertNonEmptyText(input.tenantId, 'tenantId')
      const itemCount = safeInt(input.itemCount, 'itemCount')
      const avgIn = safeInt(input.avgInputTokensPerItem, 'avgInputTokensPerItem')
      const avgOut = safeInt(input.avgOutputTokensPerItem, 'avgOutputTokensPerItem')
      if (itemCount <= 0 || avgIn < 0 || avgOut < 0) {
        throw new AppError('invalid_input', 'batch itemCount must be positive and average unit counts non-negative')
      }
      if (Number.isNaN(Date.parse(input.currentUtcIso))) {
        throw new AppError('invalid_input', 'currentUtcIso must be a valid ISO timestamp')
      }

      const totalInUnits = safeInt(itemCount * avgIn, 'totalInputUnits')
      const totalOutUnits = safeInt(itemCount * avgOut, 'totalOutputUnits')
      const regularRawMicros = safeInt(
        tokenCostMicros(totalInUnits, input.endpoint.inputPricePerMillionMicros) + tokenCostMicros(totalOutUnits, input.endpoint.outputPricePerMillionMicros),
        'regularRawMicros',
      )

      const isDeepseek = input.endpoint.provider.trim().toLowerCase().includes('deepseek')
      const scheduledWindow: BatchModelJobRecord['scheduledWindow'] =
        isDeepseek && input.urgent !== true ? 'DEEPSEEK_OFFPEAK_UTC_1630_0030' : 'IMMEDIATE_BATCH_50PCT_DISCOUNT'

      // DeepSeek UTC 16:30–00:30 错峰与 Batch API 均享 50% 原价折扣，再叠加平台标准加价
      const discountedRawMicros = mulDiv(regularRawMicros, 50, 100, 'up')
      const estimatedDiscountedMicrosUsd = Math.max(1, applyMarkup(discountedRawMicros, MARKUP_BPS_DEFAULT))

      return {
        batchId: randomUUID(),
        tenantId,
        endpointKey: input.endpoint.key,
        itemCount,
        scheduledWindow,
        estimatedDiscountedMicrosUsd,
        status: 'QUEUED',
      }
    },

    applyTenantModelPreset(tenantId, preset) {
      const tid = assertNonEmptyText(tenantId, 'tenantId')
      const selected = preset === 'HIGH_QUALITY' ? HIGH_QUALITY_PRESET : STANDARD_VALUE_PRESET
      tenantPresets.set(tid, selected)
      return selected
    },

    registerCandidateModelForOnboarding(input) {
      const key = assertNonEmptyText(input.key, 'key')
      const provider = assertNonEmptyText(input.provider, 'provider')
      const model = assertNonEmptyText(input.model, 'model')
      const dataRegion = assertNonEmptyText(input.dataRegion, 'dataRegion')

      onboardingModels.set(key, {
        key,
        provider,
        model,
        dataRegion,
        evalQualified: false,
        liveForMerchants: false,
        inputPricePerMillionMicros: null,
        outputPricePerMillionMicros: null,
      })

      return {
        key,
        stage: 'REGISTERED',
      }
    },

    recordCandidateModelEvalScore(input) {
      const key = assertNonEmptyText(input.key, 'key')
      const candidate = onboardingModels.get(key)
      if (!candidate) {
        throw new AppError('not_found', `candidate model not registered: ${key}`)
      }
      const threshold = input.minRequiredScore ?? DEFAULT_MIN_ONBOARDING_SCORE
      if (!Number.isFinite(input.benchmarkScore) || !Number.isFinite(threshold)) {
        throw new AppError('invalid_input', 'benchmarkScore and minRequiredScore must be finite numbers')
      }

      const qualified = input.benchmarkScore >= threshold
      candidate.evalQualified = qualified

      return {
        key,
        evalPassed: qualified,
      }
    },

    publishOnboardedModelWithPricing(input) {
      const key = assertNonEmptyText(input.key, 'key')
      const candidate = onboardingModels.get(key)
      if (!candidate) {
        throw new AppError('not_found', `candidate model not registered: ${key}`)
      }
      if (!candidate.evalQualified) {
        throw new AppError('precondition_failed', `candidate model ${key} has not met the evaluation benchmark threshold`)
      }

      const inPrice = safeInt(input.inputPricePerMillionMicros, 'inputPricePerMillionMicros')
      const outPrice = safeInt(input.outputPricePerMillionMicros, 'outputPricePerMillionMicros')
      if (inPrice <= 0 || outPrice <= 0) {
        throw new AppError('invalid_input', 'model pricing must be positive micro-USD integers')
      }

      candidate.inputPricePerMillionMicros = inPrice
      candidate.outputPricePerMillionMicros = outPrice
      candidate.liveForMerchants = true

      return {
        key,
        liveForMerchants: true,
      }
    },

    signCnDataProcessingConsent(input) {
      const tenantId = assertNonEmptyText(input.tenantId, 'tenantId')
      const ownerUserId = assertNonEmptyText(input.ownerUserId, 'ownerUserId')
      const version = assertNonEmptyText(input.version, 'version')
      const normalizedProviders = [...new Set(input.coveredProviders.map((p) => p.trim()).filter((p) => p.length > 0))]
      if (normalizedProviders.length === 0) {
        throw new AppError('invalid_input', 'coveredProviders must include at least one provider')
      }

      const record: CnConsentLedgerRecord = Object.freeze({
        tenantId,
        ownerUserId,
        version,
        coveredProviders: Object.freeze(normalizedProviders),
        status: 'SIGNED_ACTIVE',
        updatedAtIso: nowFn().toISOString(),
      })
      cnConsentLedger.set(tenantId, record)

      if (opts?.audit) {
        void opts.audit.record({
          tenantId,
          actor: { type: 'USER', id: ownerUserId },
          action: 'cn_consent.signed',
          targetType: 'CN_CONSENT_LEDGER',
          targetId: tenantId,
          metadata: { version, coveredProviders: normalizedProviders },
        })
      }

      return record
    },

    revokeCnDataProcessingConsent(tenantId, ownerUserId) {
      const tid = assertNonEmptyText(tenantId, 'tenantId')
      const uid = assertNonEmptyText(ownerUserId, 'ownerUserId')
      const existing = cnConsentLedger.get(tid)
      if (!existing) {
        throw new AppError('not_found', `no CN data processing consent found for tenant ${tid}`)
      }

      const revoked: CnConsentLedgerRecord = Object.freeze({
        ...existing,
        ownerUserId: uid,
        status: 'REVOKED',
        updatedAtIso: nowFn().toISOString(),
      })
      cnConsentLedger.set(tid, revoked)

      if (opts?.audit) {
        void opts.audit.record({
          tenantId: tid,
          actor: { type: 'USER', id: uid },
          action: 'cn_consent.revoked',
          targetType: 'CN_CONSENT_LEDGER',
          targetId: tid,
          metadata: { version: existing.version },
        })
      }

      return revoked
    },

    assertCnRoutingAllowedByLedger(input) {
      const tenantId = assertNonEmptyText(input.tenantId, 'tenantId')
      const provider = assertNonEmptyText(input.provider, 'provider')
      if (!isDataLevel(input.dataLevel) || forbidsThirdPartyModel(input.dataLevel)) {
        throw new AppError('data_level_forbidden', 'restricted or invalid data level cannot be sent to third-party models')
      }
      if (!requiresCnConsent(input.dataLevel)) {
        return
      }

      const record = cnConsentLedger.get(tenantId)
      if (record?.status !== 'SIGNED_ACTIVE') {
        throw new AppError('consent_required', `active CN processing consent is required for provider ${provider}`)
      }

      const targetLower = provider.toLowerCase()
      const isCovered = record.coveredProviders.some((p) => p.toLowerCase() === targetLower)
      if (!isCovered) {
        throw new AppError('consent_required', `CN processing consent for tenant ${tenantId} does not cover provider ${provider}`)
      }
    },

    buildStorefrontPrivacyVendorDisclosure(input) {
      assertNonEmptyText(input.tenantId, 'tenantId')
      const seen = new Set<string>()
      const deduplicated: Array<{ readonly provider: string; readonly dataRegion: string }> = []

      for (const ep of input.activeEndpoints) {
        const provider = ep.provider.trim()
        const dataRegion = ep.dataRegion.trim()
        if (provider.length === 0 || dataRegion.length === 0) continue
        const compositeKey = `${provider.toLowerCase()}::${dataRegion.toUpperCase()}`
        if (seen.has(compositeKey)) continue
        seen.add(compositeKey)
        deduplicated.push({ provider, dataRegion })
      }

      return deduplicated
    },
  }
}
