import { AppError, applyMarkup, MARKUP_BPS_DEFAULT, tokenCostMicros } from '@platform/core'
import { describe, expect, it } from 'vitest'
import type { ModelCallRecord, ModelEndpointDef, ModelRequest } from '../src/index.ts'
import { createModelGateway } from '../src/index.ts'
import {
  createEndpointsMap,
  createFakeTransport,
  createFakeWalletGate,
  expectAppErrorAsync,
  makeCnConsent,
  makeEligibleEligibilities,
  makeGatewayContext,
} from './fixtures.ts'

function computeExpectedRawCost(endpoint: ModelEndpointDef, usage: { inputTokens: number; outputTokens: number; cachedTokens: number }): number {
  return (
    tokenCostMicros(usage.inputTokens, endpoint.inputPricePerMillionMicros) +
    tokenCostMicros(usage.outputTokens, endpoint.outputPricePerMillionMicros) +
    tokenCostMicros(usage.cachedTokens, endpoint.cachedPricePerMillionMicros)
  )
}

function makeBaseRequest(overrides: Partial<ModelRequest> = {}): ModelRequest {
  return {
    taskKey: 'inquiry.spam',
    dataLevel: 'INTERNAL',
    modality: 'TEXT',
    variables: { subject: 'Request for valve quotation' },
    initiator: { kind: 'MEMBER', country: 'SG' },
    idempotencyKey: 'test-key-idem-001',
    ...overrides,
  }
}

describe('H1-16 ~ H1-18 网关端到端执行（createModelGateway）', () => {
  it('入模前脱敏 + 出模后还原：transport.complete 收不到明文 PII，返回值自动还原，且审计记录不含明文和正文', async () => {
    const records: ModelCallRecord[] = []
    const wallet = createFakeWalletGate(10_000_000)

    const rawEmail = 'buyer.tan@malaysia-corp.my'
    const rawPhone = '+60-12-3456789'
    const rawWechat = 'wx_buyer88'
    const rawName = '张伟'

    const { transport, calls } = createFakeTransport(async (req) => {
      const serializedVars = JSON.stringify(req.variables)
      // 入模前传输层收到的 variables 绝不能含任何明文 PII
      expect(serializedVars).not.toContain(rawEmail)
      expect(serializedVars).not.toContain(rawPhone)
      expect(serializedVars).not.toContain(rawWechat)
      expect(serializedVars).not.toContain(rawName)

      const redactedEmail = String(req.variables.email)
      const redactedPhone = String(req.variables.phone)
      const redactedWechat = String(req.variables.wechat)
      const redactedContact = String(req.variables.contact)

      return {
        rawText: `Reply to ${redactedContact} (${redactedEmail}, ${redactedPhone}, ${redactedWechat}): price list attached.`,
        usage: { inputTokens: 1000, outputTokens: 500, cachedTokens: 200 },
      }
    })

    const gateway = createModelGateway(
      makeGatewayContext({
        choice: { primaryEndpointKey: 'qwen_intl_sg', fallbackEndpointKey: null },
        walletGate: wallet.gate,
        transport,
        records,
      }),
    )

    const response = await gateway.invoke<string>(
      makeBaseRequest({
        dataLevel: 'PERSONAL',
        variables: {
          contact: `联系人：${rawName}`,
          email: rawEmail,
          phone: rawPhone,
          wechat: `WeChat: ${rawWechat}`,
        },
        idempotencyKey: 'test-key-idem-pii-01',
      }),
    )

    expect(calls).toHaveLength(1)
    expect(response.output).toContain(rawName)
    expect(response.output).toContain(rawEmail)
    expect(response.output).toContain(rawPhone)
    expect(response.output).toContain(rawWechat)

    // 校验计量与加价精确一致（qwen_intl_sg: in=1500000, out=6000000, cache=300000）
    const endpoints = createEndpointsMap()
    const ep = endpoints.get('qwen_intl_sg')
    if (!ep) throw new Error('missing fixture endpoint')
    const expectedRaw = computeExpectedRawCost(ep, {
      inputTokens: 1000,
      outputTokens: 500,
      cachedTokens: 200,
    })
    const expectedCharged = applyMarkup(expectedRaw, MARKUP_BPS_DEFAULT)
    expect(expectedRaw).toBe(4560)
    expect(expectedCharged).toBe(5928)
    expect(response.costMicrosUsd).toBe(expectedCharged)

    // 校验调用记录不包含提示词正文、回复正文与任何明文 PII
    expect(records).toHaveLength(1)
    const rec = records[0]
    if (!rec) throw new Error('missing call record')
    expect(rec.status).toBe('SUCCEEDED')
    expect(rec.rawCostMicrosUsd).toBe(expectedRaw)
    expect(rec.chargedMicrosUsd).toBe(expectedCharged)
    expect(rec.endpointKey).toBe('qwen_intl_sg')
    expect(rec.provider).toBe('qwen_intl')
    const serializedRecord = JSON.stringify(rec)
    expect(serializedRecord).not.toContain(rawEmail)
    expect(serializedRecord).not.toContain(rawPhone)
    expect(serializedRecord).not.toContain(rawWechat)
    expect(serializedRecord).not.toContain(rawName)
    expect(serializedRecord).not.toContain('price list attached')
  })

  it('H1-18 / A5-12 结构化输出重试成功：第 1、2 次不合 Schema，第 3 次合法 -> 成功返回且 3 次 token 全部累加计费', async () => {
    const records: ModelCallRecord[] = []
    const wallet = createFakeWalletGate(10_000_000)

    const outputSchema: Record<string, unknown> = {
      type: 'object',
      required: ['intent', 'confidence'],
      properties: {
        intent: { type: 'string', enum: ['rfq', 'spam', 'support'] },
        confidence: { type: 'number', minimum: 0, maximum: 1 },
      },
      additionalProperties: false,
    }

    const { transport, calls } = createFakeTransport(async (_req, callIndex) => {
      if (callIndex === 1) {
        return {
          rawText: 'not a valid json',
          usage: { inputTokens: 100, outputTokens: 20, cachedTokens: 10 },
        }
      }
      if (callIndex === 2) {
        return {
          rawText: JSON.stringify({ intent: 'unknown_kind', confidence: 0.5 }),
          usage: { inputTokens: 120, outputTokens: 25, cachedTokens: 15 },
        }
      }
      return {
        rawText: JSON.stringify({ intent: 'rfq', confidence: 0.95 }),
        usage: { inputTokens: 140, outputTokens: 30, cachedTokens: 20 },
      }
    })

    const gateway = createModelGateway(
      makeGatewayContext({
        choice: { primaryEndpointKey: 'qwen_intl_sg', fallbackEndpointKey: null, minEvalScore: 80 },
        walletGate: wallet.gate,
        transport,
        records,
      }),
    )

    const response = await gateway.invoke<{ intent: string; confidence: number }>(
      makeBaseRequest({
        taskKey: 'inquiry.spam',
        dataLevel: 'INTERNAL',
        outputSchema,
        idempotencyKey: 'test-key-idem-schema-ok',
      }),
    )

    expect(calls).toHaveLength(3)
    expect(calls.map((c) => c.attempt)).toEqual([1, 2, 3])
    expect(response.output).toEqual({ intent: 'rfq', confidence: 0.95 })
    expect(response.usage).toEqual({
      inputTokens: 360,
      outputTokens: 75,
      cachedTokens: 45,
    })

    const ep = createEndpointsMap().get('qwen_intl_sg')
    if (!ep) throw new Error('missing fixture endpoint')
    const expectedRaw = computeExpectedRawCost(ep, {
      inputTokens: 360,
      outputTokens: 75,
      cachedTokens: 45,
    })
    const expectedCharged = applyMarkup(expectedRaw, MARKUP_BPS_DEFAULT)

    expect(response.costMicrosUsd).toBe(expectedCharged)
    expect(wallet.charges).toHaveLength(1)
    expect(wallet.charges[0]?.costMicrosUsd).toBe(expectedCharged)

    expect(records).toHaveLength(1)
    expect(records[0]?.attempts).toBe(3)
    expect(records[0]?.status).toBe('SUCCEEDED')
    expect(records[0]?.usage).toEqual({ inputTokens: 360, outputTokens: 75, cachedTokens: 45 })
    expect(records[0]?.rawCostMicrosUsd).toBe(expectedRaw)
    expect(records[0]?.chargedMicrosUsd).toBe(expectedCharged)
  })

  it('H1-18 / A5-12 结构化输出连续 3 次（首次 + 重试 2 次）不合 Schema -> 抛 validation_failed，且已消耗 token 照实计费', async () => {
    const records: ModelCallRecord[] = []
    const wallet = createFakeWalletGate(10_000_000)

    const outputSchema: Record<string, unknown> = {
      type: 'object',
      required: ['intent', 'confidence'],
      properties: {
        intent: { type: 'string', enum: ['rfq', 'spam'] },
        confidence: { type: 'number', minimum: 0, maximum: 1 },
      },
      additionalProperties: false,
    }

    const { transport, calls } = createFakeTransport(async (_req, callIndex) => ({
      rawText: JSON.stringify({ intent: 'rfq', confidence: callIndex + 10 }), // 超出 maximum: 1
      usage: { inputTokens: 200, outputTokens: 40, cachedTokens: 0 },
    }))

    const gateway = createModelGateway(
      makeGatewayContext({
        choice: { primaryEndpointKey: 'qwen_intl_sg', fallbackEndpointKey: null },
        walletGate: wallet.gate,
        transport,
        records,
      }),
    )

    const err = await expectAppErrorAsync(() =>
      gateway.invoke(
        makeBaseRequest({
          outputSchema,
          idempotencyKey: 'test-key-idem-schema-fail',
        }),
      ),
    )

    expect(err.code).toBe('validation_failed')
    expect(calls).toHaveLength(3)

    const ep = createEndpointsMap().get('qwen_intl_sg')
    if (!ep) throw new Error('missing fixture endpoint')
    const expectedRaw = computeExpectedRawCost(ep, {
      inputTokens: 600,
      outputTokens: 120,
      cachedTokens: 0,
    })
    const expectedCharged = applyMarkup(expectedRaw, MARKUP_BPS_DEFAULT)

    expect(wallet.charges).toHaveLength(1)
    expect(wallet.charges[0]?.costMicrosUsd).toBe(expectedCharged)

    expect(records).toHaveLength(1)
    expect(records[0]?.status).toBe('FAILED')
    expect(records[0]?.errorCode).toBe('validation_failed')
    expect(records[0]?.attempts).toBe(3)
    expect(records[0]?.usage).toEqual({ inputTokens: 600, outputTokens: 120, cachedTokens: 0 })
    expect(records[0]?.rawCostMicrosUsd).toBe(expectedRaw)
    expect(records[0]?.chargedMicrosUsd).toBe(expectedCharged)
  })

  it('H1-17 主备切换：主端点超时/抛错时自动切换 backupEndpoint，返回 usedFallback: true 并按备用端点定价计费', async () => {
    const records: ModelCallRecord[] = []
    const wallet = createFakeWalletGate(10_000_000)

    const { transport, calls } = createFakeTransport(async (req) => {
      if (req.endpoint.key === 'claude_sonnet') {
        throw new AppError('external_unavailable', 'upstream timeout')
      }
      return {
        rawText: 'fallback response ok',
        usage: { inputTokens: 1000, outputTokens: 500, cachedTokens: 200 },
      }
    })

    const gateway = createModelGateway(
      makeGatewayContext({
        eligibilities: makeEligibleEligibilities(['anthropic']),
        choice: { primaryEndpointKey: 'claude_sonnet', fallbackEndpointKey: 'qwen_intl_sg' },
        walletGate: wallet.gate,
        transport,
        records,
      }),
    )

    const response = await gateway.invoke<string>(
      makeBaseRequest({
        initiator: { kind: 'MEMBER', country: 'SG' },
        idempotencyKey: 'test-key-idem-failover',
      }),
    )

    expect(calls.map((c) => c.endpoint.key)).toEqual(['claude_sonnet', 'qwen_intl_sg'])
    expect(response.usedFallback).toBe(true)
    expect(response.endpointKey).toBe('qwen_intl_sg')
    expect(response.output).toBe('fallback response ok')

    const fallbackEp = createEndpointsMap().get('qwen_intl_sg')
    if (!fallbackEp) throw new Error('missing fixture endpoint')
    const expectedRaw = computeExpectedRawCost(fallbackEp, {
      inputTokens: 1000,
      outputTokens: 500,
      cachedTokens: 200,
    })
    const expectedCharged = applyMarkup(expectedRaw, MARKUP_BPS_DEFAULT)
    expect(response.costMicrosUsd).toBe(expectedCharged)

    expect(records).toHaveLength(1)
    expect(records[0]?.usedFallback).toBe(true)
    expect(records[0]?.endpointKey).toBe('qwen_intl_sg')
    expect(records[0]?.provider).toBe('qwen_intl')
    expect(records[0]?.chargedMicrosUsd).toBe(expectedCharged)
  })

  it('钱包可用余额为 0 或查不到钱包时在调模型前即抛 insufficient_balance，传输层调用次数为 0', async () => {
    for (const availableMicros of [0, -100, null]) {
      const records: ModelCallRecord[] = []
      const wallet = createFakeWalletGate(availableMicros)
      const { transport, calls } = createFakeTransport(async () => ({
        rawText: 'should not run',
        usage: { inputTokens: 10, outputTokens: 10, cachedTokens: 0 },
      }))

      const gateway = createModelGateway(
        makeGatewayContext({
          choice: { primaryEndpointKey: 'qwen_intl_sg', fallbackEndpointKey: null },
          walletGate: wallet.gate,
          transport,
          records,
        }),
      )

      const err = await expectAppErrorAsync(() => gateway.invoke(makeBaseRequest({ idempotencyKey: `test-key-bal-${String(availableMicros)}` })))
      expect(err.code).toBe('insufficient_balance')
      expect(calls).toHaveLength(0)
      expect(wallet.charges).toHaveLength(0)
    }
  })

  it('路由守卫在传输层与扣费之前拦截违规请求（RESTRICTED 数据 / 无同意书 / 不合资格）', async () => {
    const wallet = createFakeWalletGate(10_000_000)
    const { transport, calls } = createFakeTransport(async () => ({
      rawText: 'should not run',
      usage: { inputTokens: 10, outputTokens: 10, cachedTokens: 0 },
    }))

    const gateway = createModelGateway(
      makeGatewayContext({
        cnConsent: null,
        eligibilities: new Map(),
        choice: { primaryEndpointKey: 'deepseek_cn', fallbackEndpointKey: null },
        walletGate: wallet.gate,
        transport,
      }),
    )

    const restrictedErr = await expectAppErrorAsync(() => gateway.invoke(makeBaseRequest({ dataLevel: 'RESTRICTED', idempotencyKey: 'test-key-r1' })))
    expect(restrictedErr.code).toBe('data_level_forbidden')

    const consentErr = await expectAppErrorAsync(() => gateway.invoke(makeBaseRequest({ dataLevel: 'INTERNAL', idempotencyKey: 'test-key-c1' })))
    expect(consentErr.code).toBe('consent_required')

    expect(calls).toHaveLength(0)
    expect(wallet.charges).toHaveLength(0)
  })

  it('自定义加价率与向上取整精确验证 + virtualKeyId 与 promptVersion 透传', async () => {
    const records: ModelCallRecord[] = []
    const wallet = createFakeWalletGate(10_000_000)

    const { transport, calls } = createFakeTransport(async () => ({
      rawText: 'ok',
      // deepseek_cn: in=270_000, out=1_100_000, cached=70_000
      // 3704 input tokens -> ceil(3704 * 270_000 / 1_000_000) = ceil(1000.08) = 1001
      // 非整除 1001 * 1.3 = 1301.3 -> 向上取整 1302 micros
      usage: { inputTokens: 3704, outputTokens: 0, cachedTokens: 0 },
    }))

    const gateway = createModelGateway(
      makeGatewayContext({
        cnConsent: makeCnConsent(),
        choice: { primaryEndpointKey: 'deepseek_cn', fallbackEndpointKey: null },
        promptVersionForTask: () => 'v2.4.1',
        walletGate: wallet.gate,
        transport,
        records,
      }),
    )

    const response = await gateway.invoke<string>(
      makeBaseRequest({
        taskKey: 'site.copy',
        dataLevel: 'INTERNAL',
        idempotencyKey: 'test-key-idem-rounding',
      }),
    )

    expect(calls).toHaveLength(1)
    expect(calls[0]?.virtualKeyId).toBe('test-key-cn-001')
    expect(calls[0]?.promptVersion).toBe('v2.4.1')

    expect(response.promptVersion).toBe('v2.4.1')
    expect(response.costMicrosUsd).toBe(applyMarkup(1001, 3000))
    expect(response.costMicrosUsd).toBe(1302)

    expect(records).toHaveLength(1)
    expect(records[0]?.rawCostMicrosUsd).toBe(1001)
    expect(records[0]?.chargedMicrosUsd).toBe(1302)
    expect(records[0]?.promptVersion).toBe('v2.4.1')
    expect(records[0]?.latencyMs).toBeGreaterThanOrEqual(0)
  })
})
