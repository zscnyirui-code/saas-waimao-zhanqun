import { AppError, type AuditEntry, type AuditSink, type HoldTicket, type WalletGate } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createGatewayAdvancedRuntimeSuite, type ModelEndpointDef, type TaskCategoryPreset } from '../src/index.ts'

function makeEndpoint(overrides: Partial<ModelEndpointDef> & Pick<ModelEndpointDef, 'key' | 'provider' | 'model'>): ModelEndpointDef {
  return {
    category: 'OPEN_OFFSHORE',
    dataRegion: 'SG',
    modalities: ['TEXT'],
    contextWindow: 128_000,
    inputPricePerMillionMicros: 2_000_000,
    outputPricePerMillionMicros: 8_000_000,
    cachedPricePerMillionMicros: 400_000,
    supportsStructuredOutput: true,
    enabled: true,
    terms: {
      usedForTraining: false,
      zeroRetentionEnabled: true,
      retentionDays: 0,
    },
    ...overrides,
  }
}

function createTrackingWalletGate(availableMicros = 50_000_000) {
  const holds = new Map<string, number>()
  const settledHoldIds = new Set<string>()
  const releasedHoldIds = new Set<string>()
  let directChargedMicros = 0
  let settledMicros = 0

  const gate: WalletGate = {
    async hold(input): Promise<HoldTicket> {
      const holdId = `hold-${input.idempotencyKey}`
      holds.set(holdId, input.estimateMicrosUsd)
      return {
        holdId,
        amountMicros: input.estimateMicrosUsd,
        currency: 'USD',
      }
    },
    async settle(input): Promise<void> {
      settledHoldIds.add(input.holdId)
      settledMicros += input.actualMicrosUsd
    },
    async release(input): Promise<void> {
      releasedHoldIds.add(input.holdId)
    },
    async charge(input): Promise<void> {
      directChargedMicros += input.costMicrosUsd
    },
    async available() {
      return { availableMicros, currency: 'USD' }
    },
  }

  return {
    gate,
    get totalDeductedMicros(): number {
      return directChargedMicros + settledMicros
    },
    get unclosedHoldsCount(): number {
      let count = 0
      for (const holdId of holds.keys()) {
        if (!settledHoldIds.has(holdId) && !releasedHoldIds.has(holdId)) {
          count += 1
        }
      }
      return count
    },
  }
}

async function expectAppErrorAsync(fn: () => Promise<unknown>): Promise<AppError> {
  let caught: unknown
  try {
    await fn()
  } catch (err) {
    caught = err
  }
  expect(caught).toBeInstanceOf(AppError)
  return caught as AppError
}

function expectAppErrorSync(fn: () => unknown): AppError {
  let caught: unknown
  try {
    fn()
  } catch (err) {
    caught = err
  }
  expect(caught).toBeInstanceOf(AppError)
  return caught as AppError
}

describe('PKG-36 模型网关流式超时切换、错峰/Batch 调度、三步上架与境内同意书台账（J2-03 验收）', () => {
  it('H1-17 正常流式调用逐块收集 StreamChunkEvent 并完成钱包扣费', async () => {
    const auditEntries: AuditEntry[] = []
    const audit: AuditSink = {
      async record(entry) {
        auditEntries.push(entry)
      },
    }
    const suite = createGatewayAdvancedRuntimeSuite({
      audit,
      now: () => new Date('2026-11-28T10:00:00.000Z'),
    })
    const wallet = createTrackingWalletGate()
    const primary = makeEndpoint({
      key: 'qwen_intl_sg',
      provider: 'qwen_intl',
      model: 'qwen-plus-intl',
    })

    const result = await suite.invokeStreamingWithTimeout({
      tenantId: 'tenant-stream-01',
      primaryEndpoint: primary,
      fallbackEndpoint: null,
      timeoutMs: 500,
      walletGate: wallet.gate,
      idempotencyKey: 'stream-idem-001',
      async *streamTransport(endpoint, signal) {
        expect(endpoint.key).toBe('qwen_intl_sg')
        expect(signal.aborted).toBe(false)
        yield 'Dear Buyer, '
        yield 'MOQ is 200 pcs '
        yield 'with FOB Ningbo terms.'
      },
    })

    expect(result.fullText).toBe('Dear Buyer, MOQ is 200 pcs with FOB Ningbo terms.')
    expect(result.usedEndpointKey).toBe('qwen_intl_sg')
    expect(result.usedFallback).toBe(false)
    expect(result.chunks.length).toBeGreaterThanOrEqual(3)
    expect(result.chunks.map((c) => c.deltaText).join('')).toBe(result.fullText)
    expect(result.chunks.some((c) => c.done)).toBe(true)
    expect(result.chargedMicrosUsd).toBeGreaterThan(0)
    expect(wallet.totalDeductedMicros).toBe(result.chargedMicrosUsd)
    expect(wallet.unclosedHoldsCount).toBe(0)
  })

  it('H1-17 主端点超过 timeoutMs 触发 AbortSignal 中断时，自动无感切换备用端点完成流式输出', async () => {
    const suite = createGatewayAdvancedRuntimeSuite()
    const wallet = createTrackingWalletGate()
    const primary = makeEndpoint({
      key: 'primary_slow_sg',
      provider: 'qwen_intl',
      model: 'qwen-max-intl',
    })
    const fallback = makeEndpoint({
      key: 'fallback_fast_sg',
      provider: 'together_sg',
      model: 'llama-3-70b-sg',
    })

    let primaryAborted = false

    const result = await suite.invokeStreamingWithTimeout({
      tenantId: 'tenant-stream-02',
      primaryEndpoint: primary,
      fallbackEndpoint: fallback,
      timeoutMs: 35,
      walletGate: wallet.gate,
      idempotencyKey: 'stream-idem-002',
      async *streamTransport(endpoint, signal) {
        if (endpoint.key === 'primary_slow_sg') {
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, 300)
            signal.addEventListener(
              'abort',
              () => {
                primaryAborted = true
                clearTimeout(timer)
                reject(new Error('stream aborted by timeout'))
              },
              { once: true },
            )
          })
          yield 'unreachable'
          return
        }
        yield 'Switched seamlessly '
        yield 'to fallback stream.'
      },
    })

    expect(primaryAborted).toBe(true)
    expect(result.usedFallback).toBe(true)
    expect(result.usedEndpointKey).toBe('fallback_fast_sg')
    expect(result.fullText).toBe('Switched seamlessly to fallback stream.')
    expect(result.chargedMicrosUsd).toBeGreaterThan(0)
    expect(wallet.totalDeductedMicros).toBe(result.chargedMicrosUsd)
    expect(wallet.unclosedHoldsCount).toBe(0)
  })

  it('H1-17 主端点在吐出首个 chunk 前抛传输异常时，自动切换备用端点完成输出', async () => {
    const suite = createGatewayAdvancedRuntimeSuite()
    const wallet = createTrackingWalletGate()
    const primary = makeEndpoint({
      key: 'primary_broken_sg',
      provider: 'qwen_intl',
      model: 'qwen-plus-intl',
    })
    const fallback = makeEndpoint({
      key: 'backup_healthy_sg',
      provider: 'together_sg',
      model: 'mistral-large-sg',
    })

    const result = await suite.invokeStreamingWithTimeout({
      tenantId: 'tenant-stream-03',
      primaryEndpoint: primary,
      fallbackEndpoint: fallback,
      timeoutMs: 500,
      walletGate: wallet.gate,
      idempotencyKey: 'stream-idem-003',
      async *streamTransport(endpoint) {
        if (endpoint.key === 'primary_broken_sg') {
          throw new Error('upstream_503_before_first_token')
        }
        yield 'Backup token 1. '
        yield 'Backup token 2.'
      },
    })

    expect(result.usedFallback).toBe(true)
    expect(result.usedEndpointKey).toBe('backup_healthy_sg')
    expect(result.fullText).toBe('Backup token 1. Backup token 2.')
    expect(result.chargedMicrosUsd).toBeGreaterThan(0)
    expect(wallet.totalDeductedMicros).toBe(result.chargedMicrosUsd)
  })

  it('H1-17 无备用端点时主端点超时或首 chunk 前报错必须抛 AppError 且零扣费', async () => {
    const suite = createGatewayAdvancedRuntimeSuite()
    const walletTimeout = createTrackingWalletGate()
    const primary = makeEndpoint({
      key: 'solo_endpoint_sg',
      provider: 'qwen_intl',
      model: 'qwen-plus-intl',
    })

    await expectAppErrorAsync(() =>
      suite.invokeStreamingWithTimeout({
        tenantId: 'tenant-stream-04',
        primaryEndpoint: primary,
        fallbackEndpoint: null,
        timeoutMs: 30,
        walletGate: walletTimeout.gate,
        idempotencyKey: 'stream-idem-timeout-fail',
        async *streamTransport(_endpoint, signal) {
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, 250)
            signal.addEventListener(
              'abort',
              () => {
                clearTimeout(timer)
                reject(new Error('aborted'))
              },
              { once: true },
            )
          })
          yield 'never'
        },
      }),
    )
    expect(walletTimeout.totalDeductedMicros).toBe(0)
    expect(walletTimeout.unclosedHoldsCount).toBe(0)

    const walletError = createTrackingWalletGate()
    await expectAppErrorAsync(() =>
      suite.invokeStreamingWithTimeout({
        tenantId: 'tenant-stream-04',
        primaryEndpoint: primary,
        timeoutMs: 300,
        walletGate: walletError.gate,
        idempotencyKey: 'stream-idem-upstream-fail',
        async *streamTransport(endpoint) {
          if (endpoint.key === 'solo_endpoint_sg') {
            throw new Error('connection_reset_before_first_chunk')
          }
          yield 'never'
        },
      }),
    )
    expect(walletError.totalDeductedMicros).toBe(0)
    expect(walletError.unclosedHoldsCount).toBe(0)
  })

  it('H1-19 非紧急任务在 DeepSeek 端点排入 UTC 16:30–00:30 错峰优惠窗口且预估费用显著低于常规原价', () => {
    const suite = createGatewayAdvancedRuntimeSuite()
    const deepseekEndpoint = makeEndpoint({
      key: 'deepseek_cn',
      provider: 'deepseek',
      model: 'deepseek-chat',
      category: 'CN_DIRECT',
      dataRegion: 'CN',
      inputPricePerMillionMicros: 2_000_000,
      outputPricePerMillionMicros: 8_000_000,
    })

    // 常规无折扣原价（不含加价）：100 * (1000 * 2 + 1000 * 8) = 1,000,000 micros USD
    const regularRawMicrosUsd = 1_000_000

    const job = suite.scheduleCostOptimizedBatchJob({
      tenantId: 'tenant-batch-01',
      endpoint: deepseekEndpoint,
      itemCount: 100,
      avgInputTokensPerItem: 1_000,
      avgOutputTokensPerItem: 1_000,
      currentUtcIso: '2026-11-28T08:00:00.000Z',
      urgent: false,
    })

    expect(job.tenantId).toBe('tenant-batch-01')
    expect(job.endpointKey).toBe('deepseek_cn')
    expect(job.itemCount).toBe(100)
    expect(job.scheduledWindow).toBe('DEEPSEEK_OFFPEAK_UTC_1630_0030')
    expect(job.estimatedDiscountedMicrosUsd).toBeGreaterThan(0)
    expect(job.estimatedDiscountedMicrosUsd).toBeLessThan(regularRawMicrosUsd * 0.8)
  })

  it('H1-19 其他支持批处理的供应商走 IMMEDIATE_BATCH_50PCT_DISCOUNT 半价通道', () => {
    const suite = createGatewayAdvancedRuntimeSuite()
    const batchEndpoint = makeEndpoint({
      key: 'openai_batch_us',
      provider: 'openai',
      model: 'gpt-4o-mini',
      category: 'RESTRICTED',
      dataRegion: 'US',
      inputPricePerMillionMicros: 2_000_000,
      outputPricePerMillionMicros: 8_000_000,
    })

    const regularRawMicrosUsd = 1_000_000

    const job = suite.scheduleCostOptimizedBatchJob({
      tenantId: 'tenant-batch-02',
      endpoint: batchEndpoint,
      itemCount: 100,
      avgInputTokensPerItem: 1_000,
      avgOutputTokensPerItem: 1_000,
      currentUtcIso: '2026-11-28T09:15:00.000Z',
      urgent: false,
    })

    expect(job.scheduledWindow).toBe('IMMEDIATE_BATCH_50PCT_DISCOUNT')
    expect(job.estimatedDiscountedMicrosUsd).toBeGreaterThan(0)
    expect(job.estimatedDiscountedMicrosUsd).toBeLessThan(regularRawMicrosUsd * 0.75)
  })

  it('H1-12 标准与高质量一键预设完整返回 7 大任务类别的模型映射', () => {
    const suite = createGatewayAdvancedRuntimeSuite()
    const requiredCategories: readonly TaskCategoryPreset[] = [
      'INTAKE_EXTRACT',
      'SITE_GENERATION',
      'SITE_PATCH',
      'TRANSLATION',
      'INQUIRY_REPLY',
      'BUYER_CHAT',
      'SOCIAL_COPY',
    ]

    const standardMap = suite.applyTenantModelPreset('tenant-preset-01', 'STANDARD_VALUE')
    const highQualityMap = suite.applyTenantModelPreset('tenant-preset-01', 'HIGH_QUALITY')

    for (const category of requiredCategories) {
      expect(typeof standardMap[category]).toBe('string')
      expect(standardMap[category].length).toBeGreaterThan(0)
      expect(typeof highQualityMap[category]).toBe('string')
      expect(highQualityMap[category].length).toBeGreaterThan(0)
    }

    const hasDifference = requiredCategories.some((cat) => standardMap[cat] !== highQualityMap[cat])
    expect(hasDifference).toBe(true)
  })

  it('H1-24 新模型上架严格执行“登记 -> 评估集跑分达标 -> 填价目发布”三步门禁', () => {
    const suite = createGatewayAdvancedRuntimeSuite()
    const candidateKey = 'qwen3_next_sg'

    // 未登记直接发布必须抛 AppError
    expectAppErrorSync(() =>
      suite.publishOnboardedModelWithPricing({
        key: candidateKey,
        inputPricePerMillionMicros: 500_000,
        outputPricePerMillionMicros: 1_500_000,
      }),
    )

    // 第一步：登记候选模型
    const reg = suite.registerCandidateModelForOnboarding({
      key: candidateKey,
      provider: 'qwen_intl',
      model: 'qwen3-next',
      dataRegion: 'SG',
    })
    expect(reg).toEqual({ key: candidateKey, stage: 'REGISTERED' })

    // 登记后未跑评估分直接发布必须抛 AppError
    expectAppErrorSync(() =>
      suite.publishOnboardedModelWithPricing({
        key: candidateKey,
        inputPricePerMillionMicros: 500_000,
        outputPricePerMillionMicros: 1_500_000,
      }),
    )

    // 第二步：跑分低于门槛（74 < 80），禁止发布上线
    const failedEval = suite.recordCandidateModelEvalScore({
      key: candidateKey,
      benchmarkScore: 74,
      minRequiredScore: 80,
    })
    expect(failedEval).toEqual({ key: candidateKey, evalPassed: false })

    expectAppErrorSync(() =>
      suite.publishOnboardedModelWithPricing({
        key: candidateKey,
        inputPricePerMillionMicros: 500_000,
        outputPricePerMillionMicros: 1_500_000,
      }),
    )

    // 重跑评估达标（89 >= 80）
    const passedEval = suite.recordCandidateModelEvalScore({
      key: candidateKey,
      benchmarkScore: 89,
      minRequiredScore: 80,
    })
    expect(passedEval).toEqual({ key: candidateKey, evalPassed: true })

    // 非法零/负价目仍须拦截
    expectAppErrorSync(() =>
      suite.publishOnboardedModelWithPricing({
        key: candidateKey,
        inputPricePerMillionMicros: 0,
        outputPricePerMillionMicros: 1_500_000,
      }),
    )

    // 第三步：达标且填合法正数价目后成功发布
    const published = suite.publishOnboardedModelWithPricing({
      key: candidateKey,
      inputPricePerMillionMicros: 500_000,
      outputPricePerMillionMicros: 1_500_000,
    })
    expect(published).toEqual({ key: candidateKey, liveForMerchants: true })
  })

  it('H1-22 境内处理同意书台账：签署前阻断非 PUBLIC 数据、签署后放行覆盖供应商、撤回后立即重新阻断', () => {
    const suite = createGatewayAdvancedRuntimeSuite({
      now: () => new Date('2026-11-28T12:00:00.000Z'),
    })
    const tenantId = 'tenant-cn-ledger-01'

    // 签署前：PUBLIC 数据允许，非 PUBLIC 数据抛 consent_required
    expect(() =>
      suite.assertCnRoutingAllowedByLedger({
        tenantId,
        provider: 'deepseek',
        dataLevel: 'PUBLIC',
      }),
    ).not.toThrow()

    const preSignErr = expectAppErrorSync(() =>
      suite.assertCnRoutingAllowedByLedger({
        tenantId,
        provider: 'deepseek',
        dataLevel: 'INTERNAL',
      }),
    )
    expect(preSignErr.code).toBe('consent_required')

    // 签署覆盖 deepseek 的同意书
    const signed = suite.signCnDataProcessingConsent({
      tenantId,
      ownerUserId: 'owner-user-01',
      version: 'v2026.11',
      coveredProviders: ['deepseek'],
    })
    expect(signed.status).toBe('SIGNED_ACTIVE')
    expect(signed.coveredProviders).toContain('deepseek')

    // 签署后：已覆盖供应商放行 INTERNAL/PERSONAL，未覆盖供应商仍抛 consent_required
    expect(() =>
      suite.assertCnRoutingAllowedByLedger({
        tenantId,
        provider: 'deepseek',
        dataLevel: 'INTERNAL',
      }),
    ).not.toThrow()

    const uncoveredErr = expectAppErrorSync(() =>
      suite.assertCnRoutingAllowedByLedger({
        tenantId,
        provider: 'dashscope_cn',
        dataLevel: 'INTERNAL',
      }),
    )
    expect(uncoveredErr.code).toBe('consent_required')

    // 所有者撤回同意书后：立即重新阻断非 PUBLIC 数据，PUBLIC 数据依旧放行
    const revoked = suite.revokeCnDataProcessingConsent(tenantId, 'owner-user-01')
    expect(revoked.status).toBe('REVOKED')

    const postRevokeErr = expectAppErrorSync(() =>
      suite.assertCnRoutingAllowedByLedger({
        tenantId,
        provider: 'deepseek',
        dataLevel: 'INTERNAL',
      }),
    )
    expect(postRevokeErr.code).toBe('consent_required')

    expect(() =>
      suite.assertCnRoutingAllowedByLedger({
        tenantId,
        provider: 'deepseek',
        dataLevel: 'PUBLIC',
      }),
    ).not.toThrow()
  })

  it('I5-15 站点隐私说明动态去重输出当前在用模型供应商与数据所在地清单', () => {
    const suite = createGatewayAdvancedRuntimeSuite()

    const disclosure = suite.buildStorefrontPrivacyVendorDisclosure({
      tenantId: 'tenant-disclosure-01',
      activeEndpoints: [
        { provider: 'qwen_intl', dataRegion: 'SG' },
        { provider: 'qwen_intl', dataRegion: 'SG' },
        { provider: 'deepseek', dataRegion: 'CN' },
        { provider: 'openai', dataRegion: 'US' },
        { provider: 'deepseek', dataRegion: 'CN' },
      ],
    })

    expect(disclosure).toHaveLength(3)
    expect(disclosure).toEqual(
      expect.arrayContaining([
        { provider: 'qwen_intl', dataRegion: 'SG' },
        { provider: 'deepseek', dataRegion: 'CN' },
        { provider: 'openai', dataRegion: 'US' },
      ]),
    )
  })
})
