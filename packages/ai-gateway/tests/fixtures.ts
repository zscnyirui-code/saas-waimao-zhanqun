import type { DataLevel, Modality, WalletGate } from '@platform/core'
import { AppError } from '@platform/core'
import type {
  CnProcessingConsentSnapshot,
  GatewayRuntimeContext,
  LlmTransport,
  ModelCallRecord,
  ModelEndpointDef,
  ProviderPolicyDef,
  RouteDecisionInput,
  SpendProtectionSnapshot,
  TaskModelChoice,
  TenantGatewayKeys,
  TenantProviderEligibility,
  TransportCompletionRequest,
  TransportCompletionResult,
} from '../src/index.ts'

export const TODAY = '2026-11-27'

export function createEndpointsMap(): Map<string, ModelEndpointDef> {
  const list: ModelEndpointDef[] = [
    {
      key: 'deepseek_cn',
      provider: 'deepseek',
      model: 'deepseek-chat',
      category: 'CN_DIRECT',
      dataRegion: 'CN',
      modalities: ['TEXT'],
      contextWindow: 128_000,
      inputPricePerMillionMicros: 270_000,
      outputPricePerMillionMicros: 1_100_000,
      cachedPricePerMillionMicros: 70_000,
      supportsStructuredOutput: true,
      enabled: true,
      evalScores: {
        'inquiry.spam': 90,
        'site.copy': 88,
        'site.chat': 87,
      },
      terms: {
        usedForTraining: false,
        zeroRetentionEnabled: true,
        retentionDays: 0,
      },
    },
    {
      key: 'dashscope_cn',
      provider: 'dashscope_cn',
      model: 'qwen-plus-cn',
      category: 'CN_DIRECT',
      dataRegion: 'CN',
      modalities: ['TEXT', 'VISION'],
      contextWindow: 128_000,
      inputPricePerMillionMicros: 400_000,
      outputPricePerMillionMicros: 1_200_000,
      cachedPricePerMillionMicros: 100_000,
      supportsStructuredOutput: true,
      enabled: true,
      evalScores: {
        'inquiry.spam': 86,
        'site.copy': 85,
      },
      terms: {
        usedForTraining: false,
        zeroRetentionEnabled: true,
        retentionDays: 0,
      },
    },
    {
      key: 'qwen_intl_sg',
      provider: 'qwen_intl',
      model: 'qwen-plus-intl',
      category: 'OPEN_OFFSHORE',
      dataRegion: 'SG',
      modalities: ['TEXT', 'VISION'],
      contextWindow: 128_000,
      inputPricePerMillionMicros: 1_500_000,
      outputPricePerMillionMicros: 6_000_000,
      cachedPricePerMillionMicros: 300_000,
      supportsStructuredOutput: true,
      enabled: true,
      evalScores: {
        'inquiry.spam': 88,
        'site.copy': 86,
        'site.chat': 89,
      },
      terms: {
        usedForTraining: false,
        zeroRetentionEnabled: true,
        retentionDays: 0,
      },
    },
    {
      key: 'oss_sg_low_eval',
      provider: 'together_sg',
      model: 'llama-3-8b-sg',
      category: 'OPEN_OFFSHORE',
      dataRegion: 'SG',
      modalities: ['TEXT'],
      contextWindow: 32_000,
      inputPricePerMillionMicros: 200_000,
      outputPricePerMillionMicros: 200_000,
      cachedPricePerMillionMicros: 50_000,
      supportsStructuredOutput: true,
      enabled: true,
      evalScores: {
        'inquiry.spam': 70,
      },
      terms: {
        usedForTraining: false,
        zeroRetentionEnabled: true,
        retentionDays: 0,
      },
    },
    {
      key: 'oss_sg_no_eval',
      provider: 'together_sg',
      model: 'mistral-7b-sg',
      category: 'OPEN_OFFSHORE',
      dataRegion: 'SG',
      modalities: ['TEXT', 'VISION'],
      contextWindow: 32_000,
      inputPricePerMillionMicros: 200_000,
      outputPricePerMillionMicros: 200_000,
      cachedPricePerMillionMicros: 50_000,
      supportsStructuredOutput: true,
      enabled: true,
      terms: {
        usedForTraining: false,
        zeroRetentionEnabled: true,
        retentionDays: 0,
      },
    },
    {
      key: 'oss_sg_disabled',
      provider: 'together_sg',
      model: 'qwen-disabled-sg',
      category: 'OPEN_OFFSHORE',
      dataRegion: 'SG',
      modalities: ['TEXT', 'VISION'],
      contextWindow: 64_000,
      inputPricePerMillionMicros: 300_000,
      outputPricePerMillionMicros: 900_000,
      cachedPricePerMillionMicros: 80_000,
      supportsStructuredOutput: true,
      enabled: false,
      evalScores: {
        'inquiry.spam': 95,
      },
      terms: {
        usedForTraining: false,
        zeroRetentionEnabled: true,
        retentionDays: 0,
      },
    },
    {
      key: 'qwen_image_sg',
      provider: 'qwen_intl',
      model: 'wanx-sg',
      category: 'OPEN_OFFSHORE',
      dataRegion: 'SG',
      modalities: ['IMAGE'],
      contextWindow: 4_096,
      inputPricePerMillionMicros: 0,
      outputPricePerMillionMicros: 0,
      cachedPricePerMillionMicros: 0,
      unitPriceMicrosUsd: 40_000,
      supportsStructuredOutput: false,
      enabled: true,
      terms: {
        usedForTraining: false,
        zeroRetentionEnabled: true,
        retentionDays: 0,
      },
    },
    {
      key: 'claude_sonnet',
      provider: 'anthropic',
      model: 'claude-sonnet-4-5',
      category: 'RESTRICTED',
      dataRegion: 'US',
      modalities: ['TEXT', 'VISION'],
      contextWindow: 200_000,
      inputPricePerMillionMicros: 3_000_000,
      outputPricePerMillionMicros: 15_000_000,
      cachedPricePerMillionMicros: 300_000,
      supportsStructuredOutput: true,
      enabled: true,
      evalScores: {
        'inquiry.spam': 96,
        'site.copy': 95,
        'site.chat': 97,
      },
      terms: {
        usedForTraining: false,
        zeroRetentionEnabled: true,
        retentionDays: 0,
      },
    },
    {
      key: 'gpt_4o',
      provider: 'openai',
      model: 'gpt-4o',
      category: 'RESTRICTED',
      dataRegion: 'US',
      modalities: ['TEXT', 'VISION'],
      contextWindow: 128_000,
      inputPricePerMillionMicros: 2_500_000,
      outputPricePerMillionMicros: 10_000_000,
      cachedPricePerMillionMicros: 1_250_000,
      supportsStructuredOutput: true,
      enabled: true,
      evalScores: {
        'inquiry.spam': 95,
        'site.copy': 94,
        'site.chat': 94,
      },
      terms: {
        usedForTraining: false,
        zeroRetentionEnabled: true,
        retentionDays: 0,
      },
    },
  ]
  return new Map(list.map((ep) => [ep.key, ep]))
}

export function createProviderPoliciesMap(): Map<string, ProviderPolicyDef> {
  return new Map<string, ProviderPolicyDef>([
    [
      'anthropic',
      {
        provider: 'anthropic',
        supportedCountries: ['US', 'SG', 'MY', 'VN', 'GB', 'JP'],
        checksIncorporationCountry: true,
        checksBeneficialOwnerCountry: true,
      },
    ],
    [
      'openai',
      {
        provider: 'openai',
        supportedCountries: ['US', 'SG', 'MY', 'VN', 'GB', 'JP'],
        checksIncorporationCountry: false,
        checksBeneficialOwnerCountry: false,
      },
    ],
  ])
}

export function makeCnConsent(overrides: Partial<CnProcessingConsentSnapshot> = {}): CnProcessingConsentSnapshot {
  return {
    active: true,
    signedByOwnerId: 'test-key-owner-001',
    version: 'v1.0',
    providers: ['deepseek', 'dashscope_cn'],
    ...overrides,
  }
}

export function makeSpendProtection(overrides: Partial<SpendProtectionSnapshot> = {}): SpendProtectionSnapshot {
  return {
    tenantDailyCapMicrosUsd: 50_000_000,
    tenantSpentTodayMicrosUsd: 1_000_000,
    platformDailyCapMicrosUsd: 500_000_000,
    platformSpentTodayMicrosUsd: 10_000_000,
    taskDailyCapMicrosUsd: 10_000_000,
    taskSpentTodayMicrosUsd: 100_000,
    ...overrides,
  }
}

export function makeGatewayKeys(overrides: Partial<TenantGatewayKeys> = {}): TenantGatewayKeys {
  return {
    cnKeyId: 'test-key-cn-001',
    cnAllowedEndpoints: new Set(['deepseek_cn', 'dashscope_cn']),
    offshoreKeyId: 'test-key-offshore-001',
    offshoreAllowedEndpoints: new Set(['qwen_intl_sg', 'oss_sg_low_eval', 'oss_sg_no_eval', 'oss_sg_disabled', 'qwen_image_sg', 'claude_sonnet', 'gpt_4o']),
    ...overrides,
  }
}

export function makeEligibleEligibilities(
  providers: readonly string[] = ['anthropic', 'openai'],
  reviewDueDate: string | null = '2027-06-01',
): Map<string, TenantProviderEligibility> {
  return new Map(
    providers.map((provider) => [
      provider,
      {
        provider,
        status: 'ELIGIBLE' as const,
        reviewDueDate,
      },
    ]),
  )
}

export interface RouteInputOverrides {
  today?: string
  taskKey?: string
  dataLevel?: DataLevel
  modality?: Modality
  initiator?: { kind: 'MEMBER' | 'BUYER' | 'SYSTEM'; country: string | null }
  outputSchema?: Record<string, unknown>
  choice?: TaskModelChoice
  endpoints?: ReadonlyMap<string, ModelEndpointDef>
  providerPolicies?: ReadonlyMap<string, ProviderPolicyDef>
  eligibilities?: ReadonlyMap<string, TenantProviderEligibility>
  cnConsent?: CnProcessingConsentSnapshot | null
  gatewayKeys?: TenantGatewayKeys
  spendProtection?: SpendProtectionSnapshot | null
}

export function makeRouteInput(overrides: RouteInputOverrides = {}): RouteDecisionInput {
  return {
    today: overrides.today ?? TODAY,
    request: {
      taskKey: overrides.taskKey ?? 'site.copy',
      dataLevel: overrides.dataLevel ?? 'PUBLIC',
      modality: overrides.modality ?? 'TEXT',
      initiator: overrides.initiator ?? { kind: 'MEMBER', country: 'SG' },
      outputSchema: overrides.outputSchema,
    },
    choice: overrides.choice ?? {
      primaryEndpointKey: 'qwen_intl_sg',
      fallbackEndpointKey: null,
    },
    endpoints: overrides.endpoints ?? createEndpointsMap(),
    providerPolicies: overrides.providerPolicies ?? createProviderPoliciesMap(),
    eligibilities: overrides.eligibilities ?? new Map(),
    cnConsent: overrides.cnConsent === undefined ? makeCnConsent() : overrides.cnConsent,
    gatewayKeys: overrides.gatewayKeys ?? makeGatewayKeys(),
    spendProtection: overrides.spendProtection === undefined ? makeSpendProtection() : overrides.spendProtection,
  }
}

export function expectAppError(fn: () => unknown): AppError {
  try {
    fn()
  } catch (err) {
    if (err instanceof AppError) return err
    throw new Error(`Expected AppError, received: ${String(err)}`)
  }
  throw new Error('Expected function to throw AppError, but it succeeded')
}

export async function expectAppErrorAsync(fn: () => Promise<unknown>): Promise<AppError> {
  try {
    await fn()
  } catch (err) {
    if (err instanceof AppError) return err
    throw new Error(`Expected AppError, received: ${String(err)}`)
  }
  throw new Error('Expected async function to throw AppError, but it resolved')
}

export interface FakeWalletControls {
  gate: WalletGate
  charges: Array<{ taskKey: string; costMicrosUsd: number; idempotencyKey: string }>
}

export function createFakeWalletGate(availableMicros: number | null = 10_000_000): FakeWalletControls {
  const charges: Array<{ taskKey: string; costMicrosUsd: number; idempotencyKey: string }> = []
  const gate: WalletGate = {
    async hold(input) {
      return {
        holdId: `test-key-hold-${input.idempotencyKey}`,
        amountMicros: input.estimateMicrosUsd,
        currency: 'USD',
      }
    },
    async settle() {},
    async release() {},
    async charge(input) {
      charges.push({
        taskKey: input.taskKey,
        costMicrosUsd: input.costMicrosUsd,
        idempotencyKey: input.idempotencyKey,
      })
    },
    async available() {
      if (availableMicros === null) return null
      return { availableMicros, currency: 'USD' }
    },
  }
  return { gate, charges }
}

export interface FakeTransportControls {
  transport: LlmTransport
  calls: TransportCompletionRequest[]
}

export function createFakeTransport(
  handler: (req: TransportCompletionRequest, callIndex: number) => Promise<TransportCompletionResult>,
): FakeTransportControls {
  const calls: TransportCompletionRequest[] = []
  const transport: LlmTransport = {
    async complete(req) {
      calls.push(req)
      return handler(req, calls.length)
    },
  }
  return { transport, calls }
}

export function makeGatewayContext(
  overrides: Partial<GatewayRuntimeContext> & {
    choice?: TaskModelChoice | null
    records?: ModelCallRecord[]
  } = {},
): GatewayRuntimeContext {
  const records = overrides.records ?? []
  const defaultWallet = createFakeWalletGate().gate
  const defaultTransport = createFakeTransport(async () => ({
    rawText: 'ok',
    usage: { inputTokens: 100, outputTokens: 50, cachedTokens: 0 },
  })).transport

  return {
    tenantId: overrides.tenantId ?? 'test-key-tenant-001',
    today: overrides.today ?? TODAY,
    markupBps: overrides.markupBps,
    choiceForTask:
      overrides.choiceForTask ??
      (() => (overrides.choice === undefined ? { primaryEndpointKey: 'qwen_intl_sg', fallbackEndpointKey: null } : overrides.choice)),
    promptVersionForTask: overrides.promptVersionForTask ?? (() => 'v1.0.0'),
    endpoints: overrides.endpoints ?? createEndpointsMap(),
    providerPolicies: overrides.providerPolicies ?? createProviderPoliciesMap(),
    eligibilities: overrides.eligibilities ?? new Map(),
    cnConsent: overrides.cnConsent === undefined ? makeCnConsent() : overrides.cnConsent,
    gatewayKeys: overrides.gatewayKeys ?? makeGatewayKeys(),
    spendProtection: overrides.spendProtection === undefined ? makeSpendProtection() : overrides.spendProtection,
    walletGate: overrides.walletGate ?? defaultWallet,
    transport: overrides.transport ?? defaultTransport,
    onCallRecorded:
      overrides.onCallRecorded ??
      ((record) => {
        records.push(record)
      }),
  }
}
