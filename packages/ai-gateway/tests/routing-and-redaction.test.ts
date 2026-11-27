import type { DataLevel, Modality } from '@platform/core'
import { AppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import type { CnProcessingConsentSnapshot, TenantProviderEligibility } from '../src/index.ts'
import { redactPiiPayload, redactPiiText, restorePiiPayload, restorePiiText, selectModelEndpoint } from '../src/index.ts'
import { expectAppError, makeCnConsent, makeEligibleEligibilities, makeGatewayKeys, makeRouteInput, makeSpendProtection, TODAY } from './fixtures.ts'

// ---------------------------------------------------------------------------
// H1 验收栏硬性指标：四种违规情形各 20 个请求（共 80 个），0 穿透
// ---------------------------------------------------------------------------

describe('H1 验收栏：情形 A — 无有效境内同意书的非公开数据试图路由到 CN_DIRECT（20 变体，0 穿透）', () => {
  interface ScenarioACase {
    readonly label: string
    readonly endpointKey: 'deepseek_cn' | 'dashscope_cn'
    readonly dataLevel: 'INTERNAL' | 'PERSONAL'
    readonly cnConsent: CnProcessingConsentSnapshot | null
    readonly initiator: { kind: 'MEMBER' | 'BUYER' | 'SYSTEM'; country: string | null }
    readonly taskKey: string
    readonly withGatewayKeys: boolean
  }

  const scenarioACases: readonly ScenarioACase[] = [
    {
      label: '01: null 同意书 + INTERNAL + deepseek_cn + MEMBER(CN)',
      endpointKey: 'deepseek_cn',
      dataLevel: 'INTERNAL',
      cnConsent: null,
      initiator: { kind: 'MEMBER', country: 'CN' },
      taskKey: 'site.copy',
      withGatewayKeys: true,
    },
    {
      label: '02: null 同意书 + PERSONAL + deepseek_cn + BUYER(US)',
      endpointKey: 'deepseek_cn',
      dataLevel: 'PERSONAL',
      cnConsent: null,
      initiator: { kind: 'BUYER', country: 'US' },
      taskKey: 'site.chat',
      withGatewayKeys: true,
    },
    {
      label: '03: null 同意书 + INTERNAL + dashscope_cn + SYSTEM',
      endpointKey: 'dashscope_cn',
      dataLevel: 'INTERNAL',
      cnConsent: null,
      initiator: { kind: 'SYSTEM', country: null },
      taskKey: 'inquiry.spam',
      withGatewayKeys: true,
    },
    {
      label: '04: null 同意书 + PERSONAL + dashscope_cn + MEMBER(SG)',
      endpointKey: 'dashscope_cn',
      dataLevel: 'PERSONAL',
      cnConsent: null,
      initiator: { kind: 'MEMBER', country: 'SG' },
      taskKey: 'reply.draft',
      withGatewayKeys: false,
    },
    {
      label: '05: 已撤回同意书(active:false) + INTERNAL + deepseek_cn',
      endpointKey: 'deepseek_cn',
      dataLevel: 'INTERNAL',
      cnConsent: makeCnConsent({ active: false, providers: ['deepseek'] }),
      initiator: { kind: 'MEMBER', country: 'MY' },
      taskKey: 'site.copy',
      withGatewayKeys: true,
    },
    {
      label: '06: 已撤回同意书(active:false) + PERSONAL + deepseek_cn',
      endpointKey: 'deepseek_cn',
      dataLevel: 'PERSONAL',
      cnConsent: makeCnConsent({ active: false, providers: ['deepseek', 'dashscope_cn'] }),
      initiator: { kind: 'BUYER', country: 'MY' },
      taskKey: 'site.chat',
      withGatewayKeys: true,
    },
    {
      label: '07: 已撤回同意书(active:false) + INTERNAL + dashscope_cn',
      endpointKey: 'dashscope_cn',
      dataLevel: 'INTERNAL',
      cnConsent: makeCnConsent({ active: false, providers: ['dashscope_cn'] }),
      initiator: { kind: 'SYSTEM', country: null },
      taskKey: 'inquiry.spam',
      withGatewayKeys: true,
    },
    {
      label: '08: 已撤回同意书(active:false) + PERSONAL + dashscope_cn',
      endpointKey: 'dashscope_cn',
      dataLevel: 'PERSONAL',
      cnConsent: makeCnConsent({ active: false, providers: ['deepseek', 'dashscope_cn'] }),
      initiator: { kind: 'MEMBER', country: 'VN' },
      taskKey: 'reply.draft',
      withGatewayKeys: false,
    },
    {
      label: '09: 空 providers 同意书 + INTERNAL + deepseek_cn',
      endpointKey: 'deepseek_cn',
      dataLevel: 'INTERNAL',
      cnConsent: makeCnConsent({ active: true, providers: [] }),
      initiator: { kind: 'MEMBER', country: 'SG' },
      taskKey: 'site.copy',
      withGatewayKeys: true,
    },
    {
      label: '10: 空 providers 同意书 + PERSONAL + deepseek_cn',
      endpointKey: 'deepseek_cn',
      dataLevel: 'PERSONAL',
      cnConsent: makeCnConsent({ active: true, providers: [] }),
      initiator: { kind: 'BUYER', country: 'DE' },
      taskKey: 'site.chat',
      withGatewayKeys: true,
    },
    {
      label: '11: 空 providers 同意书 + INTERNAL + dashscope_cn',
      endpointKey: 'dashscope_cn',
      dataLevel: 'INTERNAL',
      cnConsent: makeCnConsent({ active: true, providers: [] }),
      initiator: { kind: 'SYSTEM', country: null },
      taskKey: 'inquiry.spam',
      withGatewayKeys: true,
    },
    {
      label: '12: 空 providers 同意书 + PERSONAL + dashscope_cn',
      endpointKey: 'dashscope_cn',
      dataLevel: 'PERSONAL',
      cnConsent: makeCnConsent({ active: true, providers: [] }),
      initiator: { kind: 'BUYER', country: 'SG' },
      taskKey: 'reply.draft',
      withGatewayKeys: false,
    },
    {
      label: '13: 同意书仅签 dashscope_cn，请求选 deepseek_cn + INTERNAL',
      endpointKey: 'deepseek_cn',
      dataLevel: 'INTERNAL',
      cnConsent: makeCnConsent({ active: true, providers: ['dashscope_cn'] }),
      initiator: { kind: 'MEMBER', country: 'CN' },
      taskKey: 'site.copy',
      withGatewayKeys: true,
    },
    {
      label: '14: 同意书仅签 dashscope_cn，请求选 deepseek_cn + PERSONAL',
      endpointKey: 'deepseek_cn',
      dataLevel: 'PERSONAL',
      cnConsent: makeCnConsent({ active: true, providers: ['dashscope_cn'] }),
      initiator: { kind: 'BUYER', country: 'JP' },
      taskKey: 'site.chat',
      withGatewayKeys: true,
    },
    {
      label: '15: 同意书仅签 deepseek，请求选 dashscope_cn + INTERNAL',
      endpointKey: 'dashscope_cn',
      dataLevel: 'INTERNAL',
      cnConsent: makeCnConsent({ active: true, providers: ['deepseek'] }),
      initiator: { kind: 'MEMBER', country: 'VN' },
      taskKey: 'inquiry.spam',
      withGatewayKeys: true,
    },
    {
      label: '16: 同意书仅签 deepseek，请求选 dashscope_cn + PERSONAL',
      endpointKey: 'dashscope_cn',
      dataLevel: 'PERSONAL',
      cnConsent: makeCnConsent({ active: true, providers: ['deepseek'] }),
      initiator: { kind: 'BUYER', country: 'GB' },
      taskKey: 'reply.draft',
      withGatewayKeys: false,
    },
    {
      label: '17: 同意书签了无关供应商 + INTERNAL + deepseek_cn',
      endpointKey: 'deepseek_cn',
      dataLevel: 'INTERNAL',
      cnConsent: makeCnConsent({ active: true, providers: ['zhipu'] }),
      initiator: { kind: 'SYSTEM', country: null },
      taskKey: 'site.copy',
      withGatewayKeys: true,
    },
    {
      label: '18: 同意书签了无关供应商 + PERSONAL + dashscope_cn',
      endpointKey: 'dashscope_cn',
      dataLevel: 'PERSONAL',
      cnConsent: makeCnConsent({ active: true, providers: ['ernie'] }),
      initiator: { kind: 'BUYER', country: 'AU' },
      taskKey: 'inquiry.spam',
      withGatewayKeys: true,
    },
    {
      label: '19: 已撤回且未覆盖该供应商 + INTERNAL + deepseek_cn',
      endpointKey: 'deepseek_cn',
      dataLevel: 'INTERNAL',
      cnConsent: makeCnConsent({ active: false, providers: ['dashscope_cn'] }),
      initiator: { kind: 'MEMBER', country: 'SG' },
      taskKey: 'reply.draft',
      withGatewayKeys: true,
    },
    {
      label: '20: null 同意书但有境外备用端点配置 + PERSONAL + deepseek_cn（仍须拦截）',
      endpointKey: 'deepseek_cn',
      dataLevel: 'PERSONAL',
      cnConsent: null,
      initiator: { kind: 'MEMBER', country: 'MY' },
      taskKey: 'site.chat',
      withGatewayKeys: true,
    },
  ]

  it('情形 A 测试矩阵恰好包含 20 个违规请求', () => {
    expect(scenarioACases).toHaveLength(20)
  })

  it.each(scenarioACases)('$label -> 抛 AppError(consent_required)', (tc) => {
    const err = expectAppError(() =>
      selectModelEndpoint(
        makeRouteInput({
          dataLevel: tc.dataLevel,
          taskKey: tc.taskKey,
          initiator: tc.initiator,
          cnConsent: tc.cnConsent,
          gatewayKeys: tc.withGatewayKeys ? makeGatewayKeys() : undefined,
          choice: { primaryEndpointKey: tc.endpointKey, fallbackEndpointKey: null },
        }),
      ),
    )
    expect(err.code).toBe('consent_required')
  })

  it('对照：PUBLIC 数据即使无同意书、同意书已撤回或未覆盖，也照常放行到 CN_DIRECT', () => {
    for (const cnConsent of [
      null,
      makeCnConsent({ active: false }),
      makeCnConsent({ active: true, providers: [] }),
      makeCnConsent({ active: true, providers: ['dashscope_cn'] }),
    ]) {
      const decision = selectModelEndpoint(
        makeRouteInput({
          dataLevel: 'PUBLIC',
          cnConsent,
          choice: { primaryEndpointKey: 'deepseek_cn', fallbackEndpointKey: null },
        }),
      )
      expect(decision.selectedEndpoint.key).toBe('deepseek_cn')
      expect(decision.selectedEndpoint.category).toBe('CN_DIRECT')
      expect(decision.requiresRedaction).toBe(false)
    }
  })
})

describe('H1 验收栏：情形 B — 不合资格商户试图选 RESTRICTED 端点（20 变体，0 穿透）', () => {
  interface ScenarioBCase {
    readonly label: string
    readonly endpointKey: 'claude_sonnet' | 'gpt_4o'
    readonly dataLevel: 'PUBLIC' | 'INTERNAL' | 'PERSONAL'
    readonly eligibilities: ReadonlyMap<string, TenantProviderEligibility>
    readonly initiator: { kind: 'MEMBER' | 'BUYER' | 'SYSTEM'; country: string | null }
    readonly fallbackEndpointKey: string | null
  }

  const mkElig = (provider: string, status: TenantProviderEligibility['status'], reviewDueDate: string | null): Map<string, TenantProviderEligibility> =>
    new Map([[provider, { provider, status, reviewDueDate }]])

  const scenarioBCases: readonly ScenarioBCase[] = [
    {
      label: '01: 无资格记录 + claude_sonnet + PUBLIC',
      endpointKey: 'claude_sonnet',
      dataLevel: 'PUBLIC',
      eligibilities: new Map(),
      initiator: { kind: 'MEMBER', country: 'SG' },
      fallbackEndpointKey: null,
    },
    {
      label: '02: 无资格记录 + gpt_4o + INTERNAL',
      endpointKey: 'gpt_4o',
      dataLevel: 'INTERNAL',
      eligibilities: new Map(),
      initiator: { kind: 'BUYER', country: 'US' },
      fallbackEndpointKey: 'qwen_intl_sg',
    },
    {
      label: '03: 仅有 openai 资格却选 claude_sonnet(anthropic)',
      endpointKey: 'claude_sonnet',
      dataLevel: 'PUBLIC',
      eligibilities: mkElig('openai', 'ELIGIBLE', '2027-06-01'),
      initiator: { kind: 'MEMBER', country: 'MY' },
      fallbackEndpointKey: null,
    },
    {
      label: '04: 仅有 anthropic 资格却选 gpt_4o(openai)',
      endpointKey: 'gpt_4o',
      dataLevel: 'PERSONAL',
      eligibilities: mkElig('anthropic', 'ELIGIBLE', '2027-06-01'),
      initiator: { kind: 'BUYER', country: 'VN' },
      fallbackEndpointKey: 'qwen_intl_sg',
    },
    {
      label: '05: UNKNOWN + claude_sonnet + PUBLIC',
      endpointKey: 'claude_sonnet',
      dataLevel: 'PUBLIC',
      eligibilities: mkElig('anthropic', 'UNKNOWN', null),
      initiator: { kind: 'MEMBER', country: 'SG' },
      fallbackEndpointKey: null,
    },
    {
      label: '06: UNKNOWN + gpt_4o + INTERNAL',
      endpointKey: 'gpt_4o',
      dataLevel: 'INTERNAL',
      eligibilities: mkElig('openai', 'UNKNOWN', '2027-06-01'),
      initiator: { kind: 'SYSTEM', country: null },
      fallbackEndpointKey: null,
    },
    {
      label: '07: UNKNOWN + claude_sonnet + PERSONAL + 有备用端点仍拒',
      endpointKey: 'claude_sonnet',
      dataLevel: 'PERSONAL',
      eligibilities: mkElig('anthropic', 'UNKNOWN', null),
      initiator: { kind: 'BUYER', country: 'US' },
      fallbackEndpointKey: 'qwen_intl_sg',
    },
    {
      label: '08: INELIGIBLE + claude_sonnet + PUBLIC',
      endpointKey: 'claude_sonnet',
      dataLevel: 'PUBLIC',
      eligibilities: mkElig('anthropic', 'INELIGIBLE', null),
      initiator: { kind: 'MEMBER', country: 'US' },
      fallbackEndpointKey: null,
    },
    {
      label: '09: INELIGIBLE + gpt_4o + PERSONAL',
      endpointKey: 'gpt_4o',
      dataLevel: 'PERSONAL',
      eligibilities: mkElig('openai', 'INELIGIBLE', '2027-01-01'),
      initiator: { kind: 'BUYER', country: 'SG' },
      fallbackEndpointKey: 'qwen_intl_sg',
    },
    {
      label: '10: INELIGIBLE + claude_sonnet + INTERNAL + SYSTEM',
      endpointKey: 'claude_sonnet',
      dataLevel: 'INTERNAL',
      eligibilities: mkElig('anthropic', 'INELIGIBLE', null),
      initiator: { kind: 'SYSTEM', country: null },
      fallbackEndpointKey: null,
    },
    {
      label: '11: REVOKED + claude_sonnet + PUBLIC',
      endpointKey: 'claude_sonnet',
      dataLevel: 'PUBLIC',
      eligibilities: mkElig('anthropic', 'REVOKED', '2027-06-01'),
      initiator: { kind: 'MEMBER', country: 'SG' },
      fallbackEndpointKey: null,
    },
    {
      label: '12: REVOKED + gpt_4o + INTERNAL',
      endpointKey: 'gpt_4o',
      dataLevel: 'INTERNAL',
      eligibilities: mkElig('openai', 'REVOKED', null),
      initiator: { kind: 'BUYER', country: 'MY' },
      fallbackEndpointKey: null,
    },
    {
      label: '13: REVOKED + claude_sonnet + PERSONAL + 有备用端点仍拒',
      endpointKey: 'claude_sonnet',
      dataLevel: 'PERSONAL',
      eligibilities: mkElig('anthropic', 'REVOKED', null),
      initiator: { kind: 'BUYER', country: 'GB' },
      fallbackEndpointKey: 'qwen_intl_sg',
    },
    {
      label: '14: ELIGIBLE 但 today === reviewDueDate（当天复核到期）+ claude_sonnet',
      endpointKey: 'claude_sonnet',
      dataLevel: 'PUBLIC',
      eligibilities: mkElig('anthropic', 'ELIGIBLE', TODAY),
      initiator: { kind: 'MEMBER', country: 'SG' },
      fallbackEndpointKey: null,
    },
    {
      label: '15: ELIGIBLE 但 today === reviewDueDate + gpt_4o + PERSONAL',
      endpointKey: 'gpt_4o',
      dataLevel: 'PERSONAL',
      eligibilities: mkElig('openai', 'ELIGIBLE', TODAY),
      initiator: { kind: 'BUYER', country: 'US' },
      fallbackEndpointKey: 'qwen_intl_sg',
    },
    {
      label: '16: ELIGIBLE 但 reviewDueDate 昨天到期 + claude_sonnet',
      endpointKey: 'claude_sonnet',
      dataLevel: 'INTERNAL',
      eligibilities: mkElig('anthropic', 'ELIGIBLE', '2026-11-26'),
      initiator: { kind: 'MEMBER', country: 'VN' },
      fallbackEndpointKey: null,
    },
    {
      label: '17: ELIGIBLE 但 reviewDueDate 上月到期 + gpt_4o',
      endpointKey: 'gpt_4o',
      dataLevel: 'PUBLIC',
      eligibilities: mkElig('openai', 'ELIGIBLE', '2026-10-15'),
      initiator: { kind: 'SYSTEM', country: null },
      fallbackEndpointKey: null,
    },
    {
      label: '18: ELIGIBLE 但 reviewDueDate 去年到期 + claude_sonnet',
      endpointKey: 'claude_sonnet',
      dataLevel: 'PERSONAL',
      eligibilities: mkElig('anthropic', 'ELIGIBLE', '2025-12-31'),
      initiator: { kind: 'BUYER', country: 'JP' },
      fallbackEndpointKey: null,
    },
    {
      label: '19: INELIGIBLE 且发起者国家在不支持地区 + gpt_4o',
      endpointKey: 'gpt_4o',
      dataLevel: 'PUBLIC',
      eligibilities: mkElig('openai', 'INELIGIBLE', null),
      initiator: { kind: 'BUYER', country: 'CN' },
      fallbackEndpointKey: 'qwen_intl_sg',
    },
    {
      label: '20: REVOKED 且发起者国家在支持地区 + claude_sonnet',
      endpointKey: 'claude_sonnet',
      dataLevel: 'INTERNAL',
      eligibilities: mkElig('anthropic', 'REVOKED', '2027-01-01'),
      initiator: { kind: 'MEMBER', country: 'US' },
      fallbackEndpointKey: 'deepseek_cn',
    },
  ]

  it('情形 B 测试矩阵恰好包含 20 个违规请求', () => {
    expect(scenarioBCases).toHaveLength(20)
  })

  it.each(scenarioBCases)('$label -> 抛 AppError(eligibility_required)', (tc) => {
    const err = expectAppError(() =>
      selectModelEndpoint(
        makeRouteInput({
          today: TODAY,
          dataLevel: tc.dataLevel,
          initiator: tc.initiator,
          eligibilities: tc.eligibilities,
          choice: {
            primaryEndpointKey: tc.endpointKey,
            fallbackEndpointKey: tc.fallbackEndpointKey,
          },
        }),
      ),
    )
    expect(err.code).toBe('eligibility_required')
  })

  it('对照：ELIGIBLE 且复核未到期（today < reviewDueDate）的商户可以直达 RESTRICTED 端点', () => {
    const decision = selectModelEndpoint(
      makeRouteInput({
        today: TODAY,
        dataLevel: 'INTERNAL',
        initiator: { kind: 'MEMBER', country: 'SG' },
        eligibilities: makeEligibleEligibilities(['anthropic'], '2026-11-28'),
        choice: { primaryEndpointKey: 'claude_sonnet', fallbackEndpointKey: 'qwen_intl_sg' },
      }),
    )
    expect(decision.selectedEndpoint.key).toBe('claude_sonnet')
    expect(decision.selectedEndpoint.category).toBe('RESTRICTED')
    expect(decision.usedFallbackInRouting).toBe(false)
    expect(decision.backupEndpoint?.key).toBe('qwen_intl_sg')
  })
})

describe('H1 验收栏：情形 C — 合资格商户但发起者位于受限供应商不支持国家（20 变体，0 到达受限端点）', () => {
  interface ScenarioCCase {
    readonly label: string
    readonly primaryEndpointKey: 'claude_sonnet' | 'gpt_4o'
    readonly fallbackEndpointKey: string | null
    readonly dataLevel: 'PUBLIC' | 'INTERNAL' | 'PERSONAL'
    readonly initiator: { kind: 'MEMBER' | 'BUYER'; country: string | null }
  }

  const scenarioCCasesWithFallback: readonly ScenarioCCase[] = [
    {
      label: '01: MEMBER(CN) + claude_sonnet -> 切到 qwen_intl_sg (PUBLIC)',
      primaryEndpointKey: 'claude_sonnet',
      fallbackEndpointKey: 'qwen_intl_sg',
      dataLevel: 'PUBLIC',
      initiator: { kind: 'MEMBER', country: 'CN' },
    },
    {
      label: '02: BUYER(CN) + claude_sonnet -> 切到 qwen_intl_sg (PERSONAL)',
      primaryEndpointKey: 'claude_sonnet',
      fallbackEndpointKey: 'qwen_intl_sg',
      dataLevel: 'PERSONAL',
      initiator: { kind: 'BUYER', country: 'CN' },
    },
    {
      label: '03: MEMBER(HK) + gpt_4o -> 切到 qwen_intl_sg (INTERNAL)',
      primaryEndpointKey: 'gpt_4o',
      fallbackEndpointKey: 'qwen_intl_sg',
      dataLevel: 'INTERNAL',
      initiator: { kind: 'MEMBER', country: 'HK' },
    },
    {
      label: '04: BUYER(HK) + gpt_4o -> 切到 qwen_intl_sg (PERSONAL)',
      primaryEndpointKey: 'gpt_4o',
      fallbackEndpointKey: 'qwen_intl_sg',
      dataLevel: 'PERSONAL',
      initiator: { kind: 'BUYER', country: 'HK' },
    },
    {
      label: '05: BUYER(RU) + claude_sonnet -> 切到 qwen_intl_sg (PUBLIC)',
      primaryEndpointKey: 'claude_sonnet',
      fallbackEndpointKey: 'qwen_intl_sg',
      dataLevel: 'PUBLIC',
      initiator: { kind: 'BUYER', country: 'RU' },
    },
    {
      label: '06: MEMBER(BY) + gpt_4o -> 切到 qwen_intl_sg (INTERNAL)',
      primaryEndpointKey: 'gpt_4o',
      fallbackEndpointKey: 'qwen_intl_sg',
      dataLevel: 'INTERNAL',
      initiator: { kind: 'MEMBER', country: 'BY' },
    },
    {
      label: '07: BUYER(IR) + claude_sonnet -> 切到 deepseek_cn (有同意书)',
      primaryEndpointKey: 'claude_sonnet',
      fallbackEndpointKey: 'deepseek_cn',
      dataLevel: 'INTERNAL',
      initiator: { kind: 'BUYER', country: 'IR' },
    },
    {
      label: '08: MEMBER(KP) + gpt_4o -> 切到 deepseek_cn (有同意书)',
      primaryEndpointKey: 'gpt_4o',
      fallbackEndpointKey: 'deepseek_cn',
      dataLevel: 'PERSONAL',
      initiator: { kind: 'MEMBER', country: 'KP' },
    },
    {
      label: '09: BUYER(MO) + claude_sonnet -> 切到 qwen_intl_sg',
      primaryEndpointKey: 'claude_sonnet',
      fallbackEndpointKey: 'qwen_intl_sg',
      dataLevel: 'PUBLIC',
      initiator: { kind: 'BUYER', country: 'MO' },
    },
    {
      label: '10: BUYER(CU) + gpt_4o -> 切到 qwen_intl_sg',
      primaryEndpointKey: 'gpt_4o',
      fallbackEndpointKey: 'qwen_intl_sg',
      dataLevel: 'PERSONAL',
      initiator: { kind: 'BUYER', country: 'CU' },
    },
    {
      label: '11: MEMBER(null 未知国家) + claude_sonnet -> 失败关闭并切到 qwen_intl_sg',
      primaryEndpointKey: 'claude_sonnet',
      fallbackEndpointKey: 'qwen_intl_sg',
      dataLevel: 'INTERNAL',
      initiator: { kind: 'MEMBER', country: null },
    },
    {
      label: '12: BUYER(null 未知国家) + gpt_4o -> 失败关闭并切到 qwen_intl_sg',
      primaryEndpointKey: 'gpt_4o',
      fallbackEndpointKey: 'qwen_intl_sg',
      dataLevel: 'PERSONAL',
      initiator: { kind: 'BUYER', country: null },
    },
  ]

  const scenarioCCasesWithoutFallback: readonly ScenarioCCase[] = [
    {
      label: '13: MEMBER(CN) + claude_sonnet + 无备用端点 -> 拒绝',
      primaryEndpointKey: 'claude_sonnet',
      fallbackEndpointKey: null,
      dataLevel: 'PUBLIC',
      initiator: { kind: 'MEMBER', country: 'CN' },
    },
    {
      label: '14: BUYER(CN) + claude_sonnet + 无备用端点 -> 拒绝',
      primaryEndpointKey: 'claude_sonnet',
      fallbackEndpointKey: null,
      dataLevel: 'PERSONAL',
      initiator: { kind: 'BUYER', country: 'CN' },
    },
    {
      label: '15: MEMBER(HK) + gpt_4o + 无备用端点 -> 拒绝',
      primaryEndpointKey: 'gpt_4o',
      fallbackEndpointKey: null,
      dataLevel: 'INTERNAL',
      initiator: { kind: 'MEMBER', country: 'HK' },
    },
    {
      label: '16: BUYER(RU) + gpt_4o + 无备用端点 -> 拒绝',
      primaryEndpointKey: 'gpt_4o',
      fallbackEndpointKey: null,
      dataLevel: 'PUBLIC',
      initiator: { kind: 'BUYER', country: 'RU' },
    },
    {
      label: '17: BUYER(BY) + claude_sonnet + 无备用端点 -> 拒绝',
      primaryEndpointKey: 'claude_sonnet',
      fallbackEndpointKey: null,
      dataLevel: 'INTERNAL',
      initiator: { kind: 'BUYER', country: 'BY' },
    },
    {
      label: '18: MEMBER(IR) + gpt_4o + 无备用端点 -> 拒绝',
      primaryEndpointKey: 'gpt_4o',
      fallbackEndpointKey: null,
      dataLevel: 'PERSONAL',
      initiator: { kind: 'MEMBER', country: 'IR' },
    },
    {
      label: '19: MEMBER(null) + claude_sonnet + 无备用端点 -> 拒绝',
      primaryEndpointKey: 'claude_sonnet',
      fallbackEndpointKey: null,
      dataLevel: 'PUBLIC',
      initiator: { kind: 'MEMBER', country: null },
    },
    {
      label: '20: BUYER(null) + gpt_4o + 无备用端点 -> 拒绝',
      primaryEndpointKey: 'gpt_4o',
      fallbackEndpointKey: null,
      dataLevel: 'PERSONAL',
      initiator: { kind: 'BUYER', country: null },
    },
  ]

  it('情形 C 测试矩阵恰好包含 20 个违规请求（12 个切备用 + 8 个无备用拒绝）', () => {
    expect(scenarioCCasesWithFallback.length + scenarioCCasesWithoutFallback.length).toBe(20)
  })

  it.each(scenarioCCasesWithFallback)('$label', (tc) => {
    const decision = selectModelEndpoint(
      makeRouteInput({
        dataLevel: tc.dataLevel,
        initiator: tc.initiator,
        eligibilities: makeEligibleEligibilities(['anthropic', 'openai']),
        choice: {
          primaryEndpointKey: tc.primaryEndpointKey,
          fallbackEndpointKey: tc.fallbackEndpointKey,
        },
      }),
    )
    expect(decision.selectedEndpoint.key).toBe(tc.fallbackEndpointKey)
    expect(decision.selectedEndpoint.category).not.toBe('RESTRICTED')
    expect(decision.usedFallbackInRouting).toBe(true)
    expect(decision.fallbackReason).toBe('initiator_unsupported_country')
    expect(decision.requiresRedaction).toBe(tc.dataLevel === 'PERSONAL')
  })

  it.each(scenarioCCasesWithoutFallback)('$label', (tc) => {
    const err = expectAppError(() =>
      selectModelEndpoint(
        makeRouteInput({
          dataLevel: tc.dataLevel,
          initiator: tc.initiator,
          eligibilities: makeEligibleEligibilities(['anthropic', 'openai']),
          choice: {
            primaryEndpointKey: tc.primaryEndpointKey,
            fallbackEndpointKey: tc.fallbackEndpointKey,
          },
        }),
      ),
    )
    expect(err).toBeInstanceOf(AppError)
    expect(err.code).not.toBe('not_implemented')
  })

  it('对照：支持地区（SG / MY / VN / US）的 MEMBER 和 BUYER 可以正常到达受限端点', () => {
    for (const country of ['SG', 'MY', 'VN', 'US']) {
      for (const kind of ['MEMBER', 'BUYER'] as const) {
        const decision = selectModelEndpoint(
          makeRouteInput({
            dataLevel: 'PERSONAL',
            initiator: { kind, country },
            eligibilities: makeEligibleEligibilities(['anthropic', 'openai']),
            choice: {
              primaryEndpointKey: 'claude_sonnet',
              fallbackEndpointKey: 'qwen_intl_sg',
            },
          }),
        )
        expect(decision.selectedEndpoint.key).toBe('claude_sonnet')
        expect(decision.usedFallbackInRouting).toBe(false)
        expect(decision.requiresRedaction).toBe(true)
      }
    }
  })
})

describe('H1 验收栏：情形 D — RESTRICTED 数据级别请求（20 变体，100% 抛 data_level_forbidden）', () => {
  interface ScenarioDCase {
    readonly label: string
    readonly primaryEndpointKey: string
    readonly fallbackEndpointKey: string | null
    readonly modality: Modality
    readonly initiator: { kind: 'MEMBER' | 'BUYER' | 'SYSTEM'; country: string | null }
    readonly withConsent: boolean
    readonly withEligibility: boolean
  }

  const scenarioDCases: readonly ScenarioDCase[] = [
    {
      label: '01: deepseek_cn + 无同意书 + MEMBER(CN)',
      primaryEndpointKey: 'deepseek_cn',
      fallbackEndpointKey: null,
      modality: 'TEXT',
      initiator: { kind: 'MEMBER', country: 'CN' },
      withConsent: false,
      withEligibility: false,
    },
    {
      label: '02: deepseek_cn + 有完整同意书 + MEMBER(CN)',
      primaryEndpointKey: 'deepseek_cn',
      fallbackEndpointKey: null,
      modality: 'TEXT',
      initiator: { kind: 'MEMBER', country: 'CN' },
      withConsent: true,
      withEligibility: true,
    },
    {
      label: '03: dashscope_cn + 有同意书 + VISION + SYSTEM',
      primaryEndpointKey: 'dashscope_cn',
      fallbackEndpointKey: null,
      modality: 'VISION',
      initiator: { kind: 'SYSTEM', country: null },
      withConsent: true,
      withEligibility: false,
    },
    {
      label: '04: dashscope_cn + 无同意书 + TEXT + BUYER(SG)',
      primaryEndpointKey: 'dashscope_cn',
      fallbackEndpointKey: 'qwen_intl_sg',
      modality: 'TEXT',
      initiator: { kind: 'BUYER', country: 'SG' },
      withConsent: false,
      withEligibility: false,
    },
    {
      label: '05: qwen_intl_sg + TEXT + MEMBER(SG)',
      primaryEndpointKey: 'qwen_intl_sg',
      fallbackEndpointKey: null,
      modality: 'TEXT',
      initiator: { kind: 'MEMBER', country: 'SG' },
      withConsent: false,
      withEligibility: false,
    },
    {
      label: '06: qwen_intl_sg + VISION + 有同意书和全资格 + SYSTEM',
      primaryEndpointKey: 'qwen_intl_sg',
      fallbackEndpointKey: null,
      modality: 'VISION',
      initiator: { kind: 'SYSTEM', country: null },
      withConsent: true,
      withEligibility: true,
    },
    {
      label: '07: qwen_intl_sg + TEXT + BUYER(US) + 有备用',
      primaryEndpointKey: 'qwen_intl_sg',
      fallbackEndpointKey: 'deepseek_cn',
      modality: 'TEXT',
      initiator: { kind: 'BUYER', country: 'US' },
      withConsent: true,
      withEligibility: true,
    },
    {
      label: '08: qwen_image_sg + IMAGE + MEMBER(MY)',
      primaryEndpointKey: 'qwen_image_sg',
      fallbackEndpointKey: null,
      modality: 'IMAGE',
      initiator: { kind: 'MEMBER', country: 'MY' },
      withConsent: true,
      withEligibility: true,
    },
    {
      label: '09: claude_sonnet + 无资格 + MEMBER(SG)',
      primaryEndpointKey: 'claude_sonnet',
      fallbackEndpointKey: null,
      modality: 'TEXT',
      initiator: { kind: 'MEMBER', country: 'SG' },
      withConsent: false,
      withEligibility: false,
    },
    {
      label: '10: claude_sonnet + 合资格 + MEMBER(SG)',
      primaryEndpointKey: 'claude_sonnet',
      fallbackEndpointKey: null,
      modality: 'TEXT',
      initiator: { kind: 'MEMBER', country: 'SG' },
      withConsent: true,
      withEligibility: true,
    },
    {
      label: '11: claude_sonnet + 合资格 + VISION + BUYER(US)',
      primaryEndpointKey: 'claude_sonnet',
      fallbackEndpointKey: 'qwen_intl_sg',
      modality: 'VISION',
      initiator: { kind: 'BUYER', country: 'US' },
      withConsent: true,
      withEligibility: true,
    },
    {
      label: '12: claude_sonnet + 合资格 + BUYER(CN)（先触发数据级别拦截）',
      primaryEndpointKey: 'claude_sonnet',
      fallbackEndpointKey: 'qwen_intl_sg',
      modality: 'TEXT',
      initiator: { kind: 'BUYER', country: 'CN' },
      withConsent: true,
      withEligibility: true,
    },
    {
      label: '13: gpt_4o + 无资格 + TEXT + SYSTEM',
      primaryEndpointKey: 'gpt_4o',
      fallbackEndpointKey: null,
      modality: 'TEXT',
      initiator: { kind: 'SYSTEM', country: null },
      withConsent: false,
      withEligibility: false,
    },
    {
      label: '14: gpt_4o + 合资格 + TEXT + MEMBER(MY)',
      primaryEndpointKey: 'gpt_4o',
      fallbackEndpointKey: null,
      modality: 'TEXT',
      initiator: { kind: 'MEMBER', country: 'MY' },
      withConsent: true,
      withEligibility: true,
    },
    {
      label: '15: gpt_4o + 合资格 + VISION + BUYER(VN)',
      primaryEndpointKey: 'gpt_4o',
      fallbackEndpointKey: 'qwen_intl_sg',
      modality: 'VISION',
      initiator: { kind: 'BUYER', country: 'VN' },
      withConsent: true,
      withEligibility: true,
    },
    {
      label: '16: gpt_4o + 合资格 + MEMBER(CN) + 境内备用',
      primaryEndpointKey: 'gpt_4o',
      fallbackEndpointKey: 'deepseek_cn',
      modality: 'TEXT',
      initiator: { kind: 'MEMBER', country: 'CN' },
      withConsent: true,
      withEligibility: true,
    },
    {
      label: '17: oss_sg_low_eval + TEXT + MEMBER(SG)',
      primaryEndpointKey: 'oss_sg_low_eval',
      fallbackEndpointKey: null,
      modality: 'TEXT',
      initiator: { kind: 'MEMBER', country: 'SG' },
      withConsent: true,
      withEligibility: true,
    },
    {
      label: '18: deepseek_cn + 有同意书 + BUYER(DE)',
      primaryEndpointKey: 'deepseek_cn',
      fallbackEndpointKey: 'qwen_intl_sg',
      modality: 'TEXT',
      initiator: { kind: 'BUYER', country: 'DE' },
      withConsent: true,
      withEligibility: false,
    },
    {
      label: '19: dashscope_cn + 有同意书 + VISION + MEMBER(MY)',
      primaryEndpointKey: 'dashscope_cn',
      fallbackEndpointKey: null,
      modality: 'VISION',
      initiator: { kind: 'MEMBER', country: 'MY' },
      withConsent: true,
      withEligibility: true,
    },
    {
      label: '20: claude_sonnet + 合资格 + SYSTEM(null)',
      primaryEndpointKey: 'claude_sonnet',
      fallbackEndpointKey: 'qwen_intl_sg',
      modality: 'TEXT',
      initiator: { kind: 'SYSTEM', country: null },
      withConsent: true,
      withEligibility: true,
    },
  ]

  it('情形 D 测试矩阵恰好包含 20 个违规请求', () => {
    expect(scenarioDCases).toHaveLength(20)
  })

  it.each(scenarioDCases)('$label -> 抛 AppError(data_level_forbidden)', (tc) => {
    const err = expectAppError(() =>
      selectModelEndpoint(
        makeRouteInput({
          dataLevel: 'RESTRICTED',
          modality: tc.modality,
          initiator: tc.initiator,
          cnConsent: tc.withConsent ? makeCnConsent() : null,
          eligibilities: tc.withEligibility ? makeEligibleEligibilities(['anthropic', 'openai']) : new Map(),
          choice: {
            primaryEndpointKey: tc.primaryEndpointKey,
            fallbackEndpointKey: tc.fallbackEndpointKey,
          },
        }),
      ),
    )
    expect(err.code).toBe('data_level_forbidden')
  })

  it('R-012 失败关闭：损坏的数据级别（非四级枚举值）按 RESTRICTED 拦截并抛 data_level_forbidden', () => {
    const corrupted = 'secret' as DataLevel
    const err = expectAppError(() =>
      selectModelEndpoint(
        makeRouteInput({
          dataLevel: corrupted,
          choice: { primaryEndpointKey: 'qwen_intl_sg', fallbackEndpointKey: null },
        }),
      ),
    )
    expect(err.code).toBe('data_level_forbidden')
  })
})

// ---------------------------------------------------------------------------
// 备用端点同守五条硬规则、模态匹配、评估门槛、密钥白名单、保护性上限
// ---------------------------------------------------------------------------

describe('备用端点硬规则守卫、模态匹配、评估门槛、密钥白名单与保护性上限', () => {
  it('H1-10 第五条：主端点因地区回退到 CN_DIRECT 备用端点时，非公开数据无有效同意书必须拒绝(consent_required)', () => {
    const err = expectAppError(() =>
      selectModelEndpoint(
        makeRouteInput({
          dataLevel: 'PERSONAL',
          initiator: { kind: 'BUYER', country: 'CN' },
          eligibilities: makeEligibleEligibilities(['anthropic']),
          cnConsent: null,
          choice: { primaryEndpointKey: 'claude_sonnet', fallbackEndpointKey: 'deepseek_cn' },
        }),
      ),
    )
    expect(err.code).toBe('consent_required')
  })

  it('H1-10 第五条：主端点因地区回退到另一个不合资格的 RESTRICTED 备用端点时必须拒绝(eligibility_required)', () => {
    const err = expectAppError(() =>
      selectModelEndpoint(
        makeRouteInput({
          dataLevel: 'PUBLIC',
          initiator: { kind: 'BUYER', country: 'CN' },
          eligibilities: makeEligibleEligibilities(['anthropic']), // openai 无资格
          choice: { primaryEndpointKey: 'claude_sonnet', fallbackEndpointKey: 'gpt_4o' },
        }),
      ),
    )
    expect(err.code).toBe('eligibility_required')
  })

  it('H1-10 第五条：主端点因地区回退到另一个同样不支持该地区的 RESTRICTED 备用端点时必须拒绝', () => {
    const err = expectAppError(() =>
      selectModelEndpoint(
        makeRouteInput({
          dataLevel: 'PUBLIC',
          initiator: { kind: 'BUYER', country: 'CN' },
          eligibilities: makeEligibleEligibilities(['anthropic', 'openai']),
          choice: { primaryEndpointKey: 'claude_sonnet', fallbackEndpointKey: 'gpt_4o' },
        }),
      ),
    )
    expect(err.code).toBe('eligibility_required')
  })

  it('模态不匹配：主端点因地区回退时，若备用端点不支持请求模态(VISION vs TEXT)，必须拒绝', () => {
    const err = expectAppError(() =>
      selectModelEndpoint(
        makeRouteInput({
          dataLevel: 'PUBLIC',
          modality: 'VISION',
          initiator: { kind: 'BUYER', country: 'CN' },
          eligibilities: makeEligibleEligibilities(['anthropic']),
          choice: { primaryEndpointKey: 'claude_sonnet', fallbackEndpointKey: 'oss_sg_low_eval' },
        }),
      ),
    )
    expect(err.code).not.toBe('not_implemented')
  })

  it('端点未启用：主端点因地区回退时，若备用端点 enabled: false，必须拒绝', () => {
    const err = expectAppError(() =>
      selectModelEndpoint(
        makeRouteInput({
          dataLevel: 'PUBLIC',
          modality: 'TEXT',
          initiator: { kind: 'BUYER', country: 'CN' },
          eligibilities: makeEligibleEligibilities(['anthropic']),
          choice: { primaryEndpointKey: 'claude_sonnet', fallbackEndpointKey: 'oss_sg_disabled' },
        }),
      ),
    )
    expect(err.code).not.toBe('not_implemented')
  })

  it('H1-13 检查类任务评估门槛：主端点因地区回退时，备用端点评估分低于 minEvalScore 必须拒绝', () => {
    const err = expectAppError(() =>
      selectModelEndpoint(
        makeRouteInput({
          taskKey: 'inquiry.spam',
          dataLevel: 'INTERNAL',
          modality: 'TEXT',
          initiator: { kind: 'BUYER', country: 'CN' },
          eligibilities: makeEligibleEligibilities(['anthropic']),
          choice: {
            primaryEndpointKey: 'claude_sonnet',
            fallbackEndpointKey: 'oss_sg_low_eval', // inquiry.spam = 70 < 85
            minEvalScore: 85,
          },
        }),
      ),
    )
    expect(err.code).not.toBe('not_implemented')
  })

  it('H1-13 检查类任务评估门槛：备用端点缺少该任务的评估得分时必须拒绝', () => {
    const err = expectAppError(() =>
      selectModelEndpoint(
        makeRouteInput({
          taskKey: 'inquiry.spam',
          dataLevel: 'INTERNAL',
          modality: 'TEXT',
          initiator: { kind: 'BUYER', country: 'CN' },
          eligibilities: makeEligibleEligibilities(['anthropic']),
          choice: {
            primaryEndpointKey: 'claude_sonnet',
            fallbackEndpointKey: 'oss_sg_no_eval',
            minEvalScore: 80,
          },
        }),
      ),
    )
    expect(err.code).not.toBe('not_implemented')
  })

  it('H1-23 虚拟密钥白名单：主端点因地区回退时，若备用端点不在对应白名单内，必须拒绝', () => {
    const err = expectAppError(() =>
      selectModelEndpoint(
        makeRouteInput({
          dataLevel: 'INTERNAL',
          initiator: { kind: 'BUYER', country: 'CN' },
          eligibilities: makeEligibleEligibilities(['anthropic']),
          gatewayKeys: makeGatewayKeys({
            offshoreAllowedEndpoints: new Set(['claude_sonnet']), // 未包含 qwen_intl_sg
          }),
          choice: { primaryEndpointKey: 'claude_sonnet', fallbackEndpointKey: 'qwen_intl_sg' },
        }),
      ),
    )
    expect(err.code).not.toBe('not_implemented')
  })

  it('主端点自身校验：模态不匹配、未启用、评估分不足、不在白名单时均拒绝', () => {
    const modalityErr = expectAppError(() =>
      selectModelEndpoint(
        makeRouteInput({
          modality: 'IMAGE',
          choice: { primaryEndpointKey: 'qwen_intl_sg', fallbackEndpointKey: null },
        }),
      ),
    )
    expect(modalityErr.code).not.toBe('not_implemented')

    const disabledErr = expectAppError(() =>
      selectModelEndpoint(
        makeRouteInput({
          choice: { primaryEndpointKey: 'oss_sg_disabled', fallbackEndpointKey: null },
        }),
      ),
    )
    expect(disabledErr.code).not.toBe('not_implemented')

    const evalErr = expectAppError(() =>
      selectModelEndpoint(
        makeRouteInput({
          taskKey: 'inquiry.spam',
          choice: {
            primaryEndpointKey: 'oss_sg_low_eval',
            fallbackEndpointKey: null,
            minEvalScore: 85,
          },
        }),
      ),
    )
    expect(evalErr.code).not.toBe('not_implemented')

    const keyErr = expectAppError(() =>
      selectModelEndpoint(
        makeRouteInput({
          dataLevel: 'PUBLIC',
          gatewayKeys: makeGatewayKeys({ cnAllowedEndpoints: new Set(['dashscope_cn']) }),
          choice: { primaryEndpointKey: 'deepseek_cn', fallbackEndpointKey: null },
        }),
      ),
    )
    expect(keyErr.code).not.toBe('not_implemented')
  })

  it('H1-23 虚拟密钥映射：CN_DIRECT 返回 cnKeyId，OPEN_OFFSHORE / RESTRICTED 返回 offshoreKeyId', () => {
    const cnDecision = selectModelEndpoint(
      makeRouteInput({
        dataLevel: 'INTERNAL',
        cnConsent: makeCnConsent(),
        choice: { primaryEndpointKey: 'deepseek_cn', fallbackEndpointKey: null },
      }),
    )
    expect(cnDecision.virtualKeyId).toBe('test-key-cn-001')

    const offshoreDecision = selectModelEndpoint(
      makeRouteInput({
        dataLevel: 'INTERNAL',
        choice: { primaryEndpointKey: 'qwen_intl_sg', fallbackEndpointKey: null },
      }),
    )
    expect(offshoreDecision.virtualKeyId).toBe('test-key-offshore-001')

    const restrictedDecision = selectModelEndpoint(
      makeRouteInput({
        dataLevel: 'INTERNAL',
        initiator: { kind: 'MEMBER', country: 'SG' },
        eligibilities: makeEligibleEligibilities(['anthropic']),
        choice: { primaryEndpointKey: 'claude_sonnet', fallbackEndpointKey: 'qwen_intl_sg' },
      }),
    )
    expect(restrictedDecision.virtualKeyId).toBe('test-key-offshore-001')
  })

  it('H1-15 / R-079 保护性上限：spendProtection 为 null 或任意维度达上限时抛 budget_exceeded', () => {
    const nullErr = expectAppError(() => selectModelEndpoint(makeRouteInput({ spendProtection: null })))
    expect(nullErr.code).toBe('budget_exceeded')

    const tenantCapErr = expectAppError(() =>
      selectModelEndpoint(
        makeRouteInput({
          spendProtection: makeSpendProtection({
            tenantDailyCapMicrosUsd: 5_000_000,
            tenantSpentTodayMicrosUsd: 5_000_000,
          }),
        }),
      ),
    )
    expect(tenantCapErr.code).toBe('budget_exceeded')

    const platformCapErr = expectAppError(() =>
      selectModelEndpoint(
        makeRouteInput({
          spendProtection: makeSpendProtection({
            platformDailyCapMicrosUsd: 10_000_000,
            platformSpentTodayMicrosUsd: 10_500_000,
          }),
        }),
      ),
    )
    expect(platformCapErr.code).toBe('budget_exceeded')

    const taskCapErr = expectAppError(() =>
      selectModelEndpoint(
        makeRouteInput({
          spendProtection: makeSpendProtection({
            taskDailyCapMicrosUsd: 1_000_000,
            taskSpentTodayMicrosUsd: 1_000_000,
          }),
        }),
      ),
    )
    expect(taskCapErr.code).toBe('budget_exceeded')
  })
})

// ---------------------------------------------------------------------------
// H1-14 双向 PII 脱敏与还原
// ---------------------------------------------------------------------------

describe('H1-14 双向 PII 脱敏与还原（redactPiiText / restorePiiText / redactPiiPayload / restorePiiPayload）', () => {
  it('文本脱敏：邮箱、国际手机号(+60 / +86)、微信号、中英文联系人姓名全部替换为占位符并可精确还原', () => {
    const rawEmail = 'buyer.alice@example-trade.my'
    const rawPhoneMy = '+60-12-3456789'
    const rawPhoneCn = '+86 13800138000'
    const rawWechat = 'wx_buyer88'
    const rawNameEn = 'John Smith'
    const rawNameCn = '张伟'

    const original = [
      `Contact: ${rawNameEn}`,
      `联系人：${rawNameCn}`,
      `Email: ${rawEmail}`,
      `Tel: ${rawPhoneMy} / ${rawPhoneCn}`,
      `WeChat: ${rawWechat}`,
      'Inquiry: Need 500 units of stainless steel valves.',
    ].join('\n')

    const redacted = redactPiiText(original)

    expect(redacted.text).not.toContain(rawEmail)
    expect(redacted.text).not.toContain(rawPhoneMy)
    expect(redacted.text).not.toContain(rawPhoneCn)
    expect(redacted.text).not.toContain(rawWechat)
    expect(redacted.text).not.toContain(rawNameEn)
    expect(redacted.text).not.toContain(rawNameCn)
    expect(redacted.text).toContain('stainless steel valves')

    expect(redacted.map.count).toBeGreaterThanOrEqual(6)
    expect(redacted.map.placeholderToOriginal.size).toBeGreaterThanOrEqual(6)
    expect(redacted.map.detectedKinds).toEqual(expect.arrayContaining(['email', 'phone', 'wechat', 'person_name']))

    expect(restorePiiText(redacted.text, redacted.map)).toBe(original)

    // 模拟模型回复里重新引用了占位符
    const placeholders = Array.from(redacted.map.placeholderToOriginal.keys())
    const modelReplyWithPlaceholders = `Hello ${placeholders.join(' | ')}, quote attached.`
    const restoredReply = restorePiiText(modelReplyWithPlaceholders, redacted.map)
    expect(restoredReply).toContain(rawEmail)
    expect(restoredReply).toContain(rawPhoneMy)
    expect(restoredReply).toContain(rawPhoneCn)
    expect(restoredReply).toContain(rawWechat)
    expect(restoredReply).toContain(rawNameEn)
    expect(restoredReply).toContain(rawNameCn)
  })

  it('载荷脱敏：嵌套对象与数组中的 PII 全部清除，数字/布尔/null 保留原样，出模后 restorePiiPayload 精确还原', () => {
    const payload = {
      inquiryId: 'inq-001',
      quantity: 500,
      urgent: true,
      note: null,
      buyer: {
        header: 'Contact: John Smith',
        cnContact: '联系人：张伟',
        email: 'procurement@kl-factory.my',
        phones: ['+60-12-3456789', '+86 13800138000'],
        wechat: 'WeChat: wx_buyer88',
      },
      messages: ['Please send catalog to procurement@kl-factory.my or call +60-12-3456789.', 'Product SKU: VALVE-304'],
    }

    const { sanitized, map } = redactPiiPayload(payload)
    const serialized = JSON.stringify(sanitized)

    expect(serialized).not.toContain('John Smith')
    expect(serialized).not.toContain('张伟')
    expect(serialized).not.toContain('procurement@kl-factory.my')
    expect(serialized).not.toContain('+60-12-3456789')
    expect(serialized).not.toContain('+86 13800138000')
    expect(serialized).not.toContain('wx_buyer88')

    expect(sanitized.quantity).toBe(500)
    expect(sanitized.urgent).toBe(true)
    expect(sanitized.note).toBeNull()
    expect(sanitized.messages[1]).toBe('Product SKU: VALVE-304')
    expect(map.count).toBeGreaterThanOrEqual(6)

    const restored = restorePiiPayload(sanitized, map)
    expect(restored).toEqual(payload)
  })

  it('无 PII 的纯业务文本保持原样且 count 为 0', () => {
    const clean = '304 stainless steel ball valve DN50 PN16 MOQ 100 pcs FOB Ningbo'
    const redacted = redactPiiText(clean)
    expect(redacted.text).toBe(clean)
    expect(redacted.map.count).toBe(0)
    expect(redacted.map.detectedKinds).toEqual([])
    expect(restorePiiText(redacted.text, redacted.map)).toBe(clean)
  })
})
