// H1-14、H1-16、H1-17、H1-18 模型网关执行器：路由守卫、余额闸、脱敏还原、结构化校验重试、主备切换与计量扣费。

import { randomUUID } from 'node:crypto'
import { AppError, applyMarkup, forbidsThirdPartyModel, isDataLevel, MARKUP_BPS_DEFAULT, safeInt, tokenCostMicros } from '@platform/core'
import { z } from 'zod'
import { redactPiiPayload, restorePiiPayload, restorePiiText } from './pii.ts'
import { assertSpendProtection, resolveVirtualKeyId, selectModelEndpoint } from './routing.ts'
import type {
  GatewayRuntimeContext,
  ModelCallRecord,
  ModelEndpointDef,
  ModelGateway,
  ModelRequest,
  ModelResponse,
  RedactionMap,
  TransportCompletionResult,
} from './types.ts'

const MAX_STRUCTURED_ATTEMPTS = 3

interface EndpointUsageAccumulator {
  readonly endpoint: ModelEndpointDef
  inputTokens: number
  outputTokens: number
  cachedTokens: number
  units: number
}

function addUsage(acc: EndpointUsageAccumulator, usage: TransportCompletionResult['usage']): void {
  acc.inputTokens = safeInt(acc.inputTokens + safeInt(usage.inputTokens, 'inputTokens'), 'inputTokens')
  acc.outputTokens = safeInt(acc.outputTokens + safeInt(usage.outputTokens, 'outputTokens'), 'outputTokens')
  acc.cachedTokens = safeInt(acc.cachedTokens + safeInt(usage.cachedTokens, 'cachedTokens'), 'cachedTokens')
  if (usage.units !== undefined) {
    acc.units = safeInt(acc.units + safeInt(usage.units, 'units'), 'units')
  }
}

function computeBucketRawCost(acc: EndpointUsageAccumulator): number {
  const tokenRaw =
    tokenCostMicros(acc.inputTokens, acc.endpoint.inputPricePerMillionMicros) +
    tokenCostMicros(acc.outputTokens, acc.endpoint.outputPricePerMillionMicros) +
    tokenCostMicros(acc.cachedTokens, acc.endpoint.cachedPricePerMillionMicros)
  const unitPrice = acc.endpoint.unitPriceMicrosUsd ?? 0
  const unitRaw = acc.units > 0 && unitPrice > 0 ? safeInt(BigInt(acc.units) * BigInt(safeInt(unitPrice, 'unitPriceMicrosUsd')), 'unitRawCost') : 0
  return safeInt(tokenRaw + unitRaw, 'rawCostMicrosUsd')
}

function summarizeCosts(
  buckets: Map<string, EndpointUsageAccumulator>,
  markupBps: number,
): {
  usage: { inputTokens: number; outputTokens: number; cachedTokens: number }
  rawCostMicrosUsd: number
  chargedMicrosUsd: number
} {
  let inputTokens = 0
  let outputTokens = 0
  let cachedTokens = 0
  let rawCostMicrosUsd = 0

  for (const bucket of buckets.values()) {
    inputTokens = safeInt(inputTokens + bucket.inputTokens, 'inputTokens')
    outputTokens = safeInt(outputTokens + bucket.outputTokens, 'outputTokens')
    cachedTokens = safeInt(cachedTokens + bucket.cachedTokens, 'cachedTokens')
    rawCostMicrosUsd = safeInt(rawCostMicrosUsd + computeBucketRawCost(bucket), 'rawCostMicrosUsd')
  }

  const chargedMicrosUsd = applyMarkup(rawCostMicrosUsd, markupBps)
  return {
    usage: { inputTokens, outputTokens, cachedTokens },
    rawCostMicrosUsd,
    chargedMicrosUsd,
  }
}

function validateStructuredResult(
  result: TransportCompletionResult,
  validator: z.ZodType,
  redactionMap: RedactionMap | null,
): { ok: true; value: unknown } | { ok: false } {
  let candidate: unknown
  if (result.parsedJson !== undefined) {
    candidate = result.parsedJson
  } else {
    try {
      candidate = JSON.parse(result.rawText)
    } catch {
      return { ok: false }
    }
  }
  const restored = redactionMap !== null ? restorePiiPayload(candidate, redactionMap) : candidate
  const parsed = validator.safeParse(restored)
  if (!parsed.success) return { ok: false }
  return { ok: true, value: parsed.data }
}

/** 创建模型网关实例：统一执行路由守卫、余额闸、脱敏还原、重试/主备切换与计量扣费 */
export function createModelGateway(ctx: GatewayRuntimeContext): ModelGateway {
  const markupBps = ctx.markupBps ?? MARKUP_BPS_DEFAULT

  return {
    async invoke<T = unknown>(request: ModelRequest): Promise<ModelResponse<T>> {
      // 先执行不依赖选型的硬性数据级别与预算上限检查（R-012 / R-079）
      if (!isDataLevel(request.dataLevel) || forbidsThirdPartyModel(request.dataLevel)) {
        throw new AppError('data_level_forbidden', 'restricted or invalid data level cannot be sent to third-party models')
      }
      assertSpendProtection(ctx.spendProtection)

      const choice = ctx.choiceForTask(request.taskKey)
      if (choice === null) {
        throw new AppError('not_found', `no model choice configured for task ${request.taskKey}`)
      }

      // H1-09 / H1-10：五条硬规则纯函数路由
      const decision = selectModelEndpoint({
        today: ctx.today,
        request: {
          taskKey: request.taskKey,
          dataLevel: request.dataLevel,
          modality: request.modality,
          initiator: request.initiator,
          outputSchema: request.outputSchema,
        },
        choice,
        endpoints: ctx.endpoints,
        providerPolicies: ctx.providerPolicies,
        eligibilities: ctx.eligibilities,
        cnConsent: ctx.cnConsent,
        gatewayKeys: ctx.gatewayKeys,
        spendProtection: ctx.spendProtection,
      })

      // A5 余额闸：查不到钱包或可用余额 <= 0 时拒绝，传输层 0 调用
      const balance = await ctx.walletGate.available()
      if (balance === null || !Number.isSafeInteger(balance.availableMicros) || balance.availableMicros <= 0) {
        throw new AppError('insufficient_balance', 'wallet balance is insufficient')
      }

      // 编译结构化校验器（zod v4 内置 z.fromJSONSchema）
      let schemaValidator: z.ZodType | null = null
      if (request.outputSchema !== undefined) {
        try {
          schemaValidator = z.fromJSONSchema(request.outputSchema)
        } catch {
          throw new AppError('invalid_input', 'invalid outputSchema JSON Schema')
        }
      }

      // H1-14：PERSONAL 数据入模前脱敏
      let variablesToSend = request.variables
      let redactionMap: RedactionMap | null = null
      if (decision.requiresRedaction) {
        const redacted = redactPiiPayload(request.variables)
        variablesToSend = redacted.sanitized
        redactionMap = redacted.map
      }

      const callId = randomUUID()
      const promptVersion = ctx.promptVersionForTask?.(request.taskKey) ?? 'v1.0.0'
      const startedAt = Date.now()

      const buckets = new Map<string, EndpointUsageAccumulator>()
      const getBucket = (ep: ModelEndpointDef): EndpointUsageAccumulator => {
        const existing = buckets.get(ep.key)
        if (existing !== undefined) return existing
        const created: EndpointUsageAccumulator = {
          endpoint: ep,
          inputTokens: 0,
          outputTokens: 0,
          cachedTokens: 0,
          units: 0,
        }
        buckets.set(ep.key, created)
        return created
      }

      let totalAttempts = 0
      let activeEndpoint = decision.selectedEndpoint
      let usedFallback = decision.usedFallbackInRouting

      const runOnEndpoint = async (
        endpoint: ModelEndpointDef,
        virtualKeyId: string | null,
      ): Promise<{ ok: true; output: unknown } | { ok: false; kind: 'schema_failed' }> => {
        const maxAttempts = schemaValidator !== null ? MAX_STRUCTURED_ATTEMPTS : 1
        const bucket = getBucket(endpoint)

        for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
          totalAttempts += 1
          const result = await ctx.transport.complete({
            endpoint,
            virtualKeyId,
            taskKey: request.taskKey,
            promptVersion,
            variables: variablesToSend,
            outputSchema: request.outputSchema,
            maxOutputTokens: request.maxOutputTokens,
            attempt,
          })
          addUsage(bucket, result.usage)

          if (schemaValidator === null) {
            const textOutput = redactionMap !== null ? restorePiiText(result.rawText, redactionMap) : result.rawText
            return { ok: true, output: textOutput }
          }

          const checked = validateStructuredResult(result, schemaValidator, redactionMap)
          if (checked.ok) {
            return { ok: true, output: checked.value }
          }
        }
        return { ok: false, kind: 'schema_failed' }
      }

      let outcome: { ok: true; output: unknown } | { ok: false; error: AppError }
      try {
        const primaryResult = await runOnEndpoint(decision.selectedEndpoint, decision.virtualKeyId)
        outcome = primaryResult.ok
          ? primaryResult
          : { ok: false, error: new AppError('validation_failed', 'model output failed JSON Schema validation after retries') }
      } catch (primaryErr) {
        // H1-17：主端点传输抛错且存在已通过硬规则校验的备用端点时，自动切换备用端点
        if (decision.backupEndpoint !== null) {
          activeEndpoint = decision.backupEndpoint
          usedFallback = true
          const backupKeyId = resolveVirtualKeyId(activeEndpoint, ctx.gatewayKeys)
          try {
            const backupResult = await runOnEndpoint(activeEndpoint, backupKeyId)
            outcome = backupResult.ok
              ? backupResult
              : { ok: false, error: new AppError('validation_failed', 'backup model output failed JSON Schema validation after retries') }
          } catch (backupErr) {
            outcome = {
              ok: false,
              error: backupErr instanceof AppError ? backupErr : new AppError('external_unavailable', 'model transport failed on backup endpoint'),
            }
          }
        } else {
          outcome = {
            ok: false,
            error: primaryErr instanceof AppError ? primaryErr : new AppError('external_unavailable', 'model transport failed'),
          }
        }
      }

      const { usage, rawCostMicrosUsd, chargedMicrosUsd } = summarizeCosts(buckets, markupBps)

      // H1-18 / A5-12：凡产生实际 token/单元消耗（含校验失败重试），均照实向钱包扣费
      if (chargedMicrosUsd > 0) {
        await ctx.walletGate.charge({
          taskKey: request.taskKey,
          costMicrosUsd: chargedMicrosUsd,
          idempotencyKey: request.idempotencyKey,
          meta: {
            callId,
            endpointKey: activeEndpoint.key,
            provider: activeEndpoint.provider,
            usedFallback,
            attempts: totalAttempts,
          },
        })
      }

      const latencyMs = Math.max(0, Date.now() - startedAt)
      const record: ModelCallRecord = outcome.ok
        ? {
            callId,
            tenantId: ctx.tenantId,
            taskKey: request.taskKey,
            dataLevel: request.dataLevel,
            modality: request.modality,
            initiatorKind: request.initiator.kind,
            initiatorCountry: request.initiator.country,
            endpointKey: activeEndpoint.key,
            provider: activeEndpoint.provider,
            promptVersion,
            usedFallback,
            attempts: totalAttempts,
            usage,
            rawCostMicrosUsd,
            chargedMicrosUsd,
            latencyMs,
            status: 'SUCCEEDED',
            idempotencyKey: request.idempotencyKey,
          }
        : {
            callId,
            tenantId: ctx.tenantId,
            taskKey: request.taskKey,
            dataLevel: request.dataLevel,
            modality: request.modality,
            initiatorKind: request.initiator.kind,
            initiatorCountry: request.initiator.country,
            endpointKey: activeEndpoint.key,
            provider: activeEndpoint.provider,
            promptVersion,
            usedFallback,
            attempts: totalAttempts,
            usage,
            rawCostMicrosUsd,
            chargedMicrosUsd,
            latencyMs,
            status: 'FAILED',
            errorCode: outcome.error.code,
            idempotencyKey: request.idempotencyKey,
          }

      await ctx.onCallRecorded?.(record)

      if (!outcome.ok) {
        throw outcome.error
      }

      return {
        output: outcome.output as T,
        endpointKey: activeEndpoint.key,
        usedFallback,
        usage,
        costMicrosUsd: chargedMicrosUsd,
        promptVersion,
        callId,
      }
    },
  }
}
