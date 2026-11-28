import { describe, expect, it } from 'vitest'
import {
  buildBuyerSafeContext,
  checkInputLimits,
  computeTextSimilarity,
  DEFAULT_INPUT_LIMITS,
  detectPromptInjection,
  evaluateSocialPublishGates,
  runSiteReleaseQa,
  scanClaimsAndOutput,
  wrapUntrustedData,
} from '../src/index.ts'

describe('@platform/guards 统一导出门面契约核验', () => {
  it('完整导出 H5 护栏、F3 七道社媒闸门与 C6 发布质检确定性函数', () => {
    expect(typeof runSiteReleaseQa).toBe('function')
    expect(typeof evaluateSocialPublishGates).toBe('function')
    expect(typeof computeTextSimilarity).toBe('function')
    expect(typeof checkInputLimits).toBe('function')
    expect(typeof detectPromptInjection).toBe('function')
    expect(typeof wrapUntrustedData).toBe('function')
    expect(typeof scanClaimsAndOutput).toBe('function')
    expect(typeof buildBuyerSafeContext).toBe('function')
    expect(DEFAULT_INPUT_LIMITS.maxTextChars).toBeGreaterThan(0)
  })
})
