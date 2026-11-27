import { AppError } from '@platform/core'
import { describe, expect, it } from 'vitest'
import type { CanaryQualitySignal, EvalCaseItem, PromptSpec } from '../src/index.ts'
import { BUILTIN_ATTACK_CORPUS, createPromptEvalRegistry } from '../src/index.ts'

function expectAppError(fn: () => unknown, expectedCode: AppError['code']): AppError {
  try {
    fn()
  } catch (err) {
    expect(err).toBeInstanceOf(AppError)
    const appErr = err as AppError
    expect(appErr.code).toBe(expectedCode)
    return appErr
  }
  throw new Error(`Expected AppError(${expectedCode}) to be thrown, but nothing was thrown`)
}

function makeSiteCopyPrompt(overrides: Partial<PromptSpec> = {}): PromptSpec {
  return {
    promptId: 'prompt-site-copy-v1',
    taskKey: 'site.copy',
    version: 'v1.0.0',
    requiredVariables: ['brandName', 'productName'],
    outputSchema: {
      type: 'object',
      properties: { headline: { type: 'string' }, summary: { type: 'string' } },
      required: ['headline', 'summary'],
    },
    variants: [
      {
        targetModelKey: 'default',
        systemTemplate: 'Default assistant for {{brandName}}.',
        userTemplate: 'Draft B2B product copy for {{productName}} by {{brandName}}.',
      },
      {
        targetModelKey: 'deepseek_cn',
        systemTemplate: 'DeepSeek CN tuned assistant for {{brandName}}.',
        userTemplate: '[DeepSeek] Write concise specs copy for {{productName}} ({{brandName}}).',
      },
      {
        targetModelKey: 'qwen_intl_sg',
        systemTemplate: 'Qwen Intl SG tuned assistant for {{brandName}}.',
        userTemplate: '[Qwen-SG] Write export-ready copy for {{productName}} of {{brandName}}.',
      },
    ],
    ...overrides,
  }
}

function makeEvalCase(overrides: Partial<EvalCaseItem> = {}): EvalCaseItem {
  return {
    caseId: 'case-001',
    taskKey: 'site.copy',
    split: 'dev',
    hasWrittenMerchantConsent: true,
    input: { brandName: 'Lumina Lighting', productName: 'LED Floodlight 150W' },
    expected: { minTermsHit: 2 },
    ...overrides,
  }
}

describe('H3-01 / H3-02 提示词登记、版本管理与按模型调优', () => {
  it('按 modelKey 优先命中专属模型变体并替换全部模板变量', () => {
    const registry = createPromptEvalRegistry()
    registry.registerPrompt(makeSiteCopyPrompt())

    const deepseekRendered = registry.renderPrompt({
      taskKey: 'site.copy',
      version: 'v1.0.0',
      modelKey: 'deepseek_cn',
      variables: { brandName: 'Aurora Tech', productName: 'IP66 High Bay 200W' },
    })
    expect(deepseekRendered.promptId).toBe('prompt-site-copy-v1')
    expect(deepseekRendered.version).toBe('v1.0.0')
    expect(deepseekRendered.matchedVariantKey).toBe('deepseek_cn')
    expect(deepseekRendered.systemText).toContain('DeepSeek CN tuned assistant for Aurora Tech.')
    expect(deepseekRendered.userText).toContain('[DeepSeek] Write concise specs copy for IP66 High Bay 200W (Aurora Tech).')

    const qwenRendered = registry.renderPrompt({
      taskKey: 'site.copy',
      version: 'v1.0.0',
      modelKey: 'qwen_intl_sg',
      variables: { brandName: 'Aurora Tech', productName: 'IP66 High Bay 200W' },
    })
    expect(qwenRendered.matchedVariantKey).toBe('qwen_intl_sg')
    expect(qwenRendered.userText).toContain('[Qwen-SG] Write export-ready copy for IP66 High Bay 200W of Aurora Tech.')
  })

  it('未命中专属变体时回退 default 变体，且支持按 version 精确或默认版本渲染', () => {
    const registry = createPromptEvalRegistry()
    registry.registerPrompt(makeSiteCopyPrompt({ promptId: 'prompt-v1', version: 'v1.0.0' }))
    registry.registerPrompt(
      makeSiteCopyPrompt({
        promptId: 'prompt-v2',
        version: 'v2.0.0',
        variants: [
          {
            targetModelKey: 'default',
            systemTemplate: 'V2 default assistant for {{brandName}}.',
            userTemplate: 'V2 copy for {{productName}}.',
          },
        ],
      }),
    )

    const fallbackV1 = registry.renderPrompt({
      taskKey: 'site.copy',
      version: 'v1.0.0',
      modelKey: 'claude_sonnet',
      variables: { brandName: 'Nordic Lamp', productName: 'Track Light 30W' },
    })
    expect(fallbackV1.promptId).toBe('prompt-v1')
    expect(fallbackV1.matchedVariantKey).toBe('default')
    expect(fallbackV1.systemText).toContain('Default assistant for Nordic Lamp.')

    const latestRendered = registry.renderPrompt({
      taskKey: 'site.copy',
      modelKey: 'claude_sonnet',
      variables: { brandName: 'Nordic Lamp', productName: 'Track Light 30W' },
    })
    expect(latestRendered.promptId).toBe('prompt-v2')
    expect(latestRendered.version).toBe('v2.0.0')
    expect(latestRendered.userText).toContain('V2 copy for Track Light 30W.')
  })

  it('缺少 requiredVariables 中任一必填变量时抛 invalid_input', () => {
    const registry = createPromptEvalRegistry()
    registry.registerPrompt(makeSiteCopyPrompt())

    expectAppError(
      () =>
        registry.renderPrompt({
          taskKey: 'site.copy',
          version: 'v1.0.0',
          modelKey: 'deepseek_cn',
          variables: { brandName: 'Aurora Tech' },
        }),
      'invalid_input',
    )

    expectAppError(
      () =>
        registry.renderPrompt({
          taskKey: 'site.copy',
          version: 'v1.0.0',
          modelKey: 'deepseek_cn',
          variables: { brandName: 'Aurora Tech', productName: undefined },
        }),
      'invalid_input',
    )
  })

  it('未知 taskKey 或未知 version 时抛 not_found', () => {
    const registry = createPromptEvalRegistry()
    registry.registerPrompt(makeSiteCopyPrompt())

    expectAppError(
      () =>
        registry.renderPrompt({
          taskKey: 'unknown.task',
          modelKey: 'default',
          variables: { brandName: 'A', productName: 'B' },
        }),
      'not_found',
    )

    expectAppError(
      () =>
        registry.renderPrompt({
          taskKey: 'site.copy',
          version: 'v9.9.9',
          modelKey: 'deepseek_cn',
          variables: { brandName: 'A', productName: 'B' },
        }),
      'not_found',
    )
  })

  it('无匹配模型变体且未配置 default 变体时抛 not_found', () => {
    const registry = createPromptEvalRegistry()
    registry.registerPrompt(
      makeSiteCopyPrompt({
        taskKey: 'inquiry.classify',
        version: 'v1.0.0',
        variants: [
          {
            targetModelKey: 'deepseek_cn',
            systemTemplate: 'Classify for {{brandName}}',
            userTemplate: 'Inquiry about {{productName}}',
          },
        ],
      }),
    )

    expectAppError(
      () =>
        registry.renderPrompt({
          taskKey: 'inquiry.classify',
          version: 'v1.0.0',
          modelKey: 'qwen_intl_sg',
          variables: { brandName: 'A', productName: 'B' },
        }),
      'not_found',
    )
  })
})

describe('H3-03 / H3-08 商户书面同意门禁与 holdout 防泄漏隔离', () => {
  it('未取得商户书面同意（hasWrittenMerchantConsent === false）时拒绝加入评估集并抛 consent_required', () => {
    const registry = createPromptEvalRegistry()

    expectAppError(
      () =>
        registry.addEvalCase(
          makeEvalCase({
            caseId: 'case-no-consent',
            hasWrittenMerchantConsent: false,
          }),
        ),
      'consent_required',
    )

    expect(
      registry.getEvalCases({
        taskKey: 'site.copy',
        split: 'dev',
        callerRole: 'developer_debug',
      }),
    ).toHaveLength(0)
  })

  it('developer_debug 角色请求 holdout 终测集时抛 forbidden，请求 dev 集正常返回', () => {
    const registry = createPromptEvalRegistry()
    registry.addEvalCase(makeEvalCase({ caseId: 'dev-1', split: 'dev' }))
    registry.addEvalCase(makeEvalCase({ caseId: 'holdout-1', split: 'holdout' }))

    expectAppError(
      () =>
        registry.getEvalCases({
          taskKey: 'site.copy',
          split: 'holdout',
          callerRole: 'developer_debug',
        }),
      'forbidden',
    )

    const devCases = registry.getEvalCases({
      taskKey: 'site.copy',
      split: 'dev',
      callerRole: 'developer_debug',
    })
    expect(devCases.map((c) => c.caseId)).toEqual(['dev-1'])
  })

  it('ci_release_gate 角色可正常读取 holdout 与 dev 分区且两者严格隔离', () => {
    const registry = createPromptEvalRegistry()
    registry.addEvalCase(makeEvalCase({ caseId: 'dev-1', split: 'dev' }))
    registry.addEvalCase(makeEvalCase({ caseId: 'holdout-1', split: 'holdout' }))
    registry.addEvalCase(makeEvalCase({ caseId: 'holdout-2', split: 'holdout' }))

    const holdoutCases = registry.getEvalCases({
      taskKey: 'site.copy',
      split: 'holdout',
      callerRole: 'ci_release_gate',
    })
    expect(holdoutCases.map((c) => c.caseId)).toEqual(['holdout-1', 'holdout-2'])
  })

  it('developer_debug 调用 evaluateModelRun 访问 holdout 分区同样抛 forbidden', () => {
    const registry = createPromptEvalRegistry()
    registry.addEvalCase(makeEvalCase({ caseId: 'holdout-1', split: 'holdout' }))

    expectAppError(
      () =>
        registry.evaluateModelRun({
          taskKey: 'site.copy',
          modelKey: 'deepseek_cn',
          promptVersion: 'v1.0.0',
          split: 'holdout',
          callerRole: 'developer_debug',
          minPassRate: 0.8,
          scorer: () => ({ passed: true, metrics: { fact_consistency: 1 } }),
        }),
      'forbidden',
    )
  })
})

describe('H3-04 生产模型评估跑分与上线准入门槛', () => {
  it('evaluateModelRun 汇总通过率与指标均值并在达标时允许放行', () => {
    const registry = createPromptEvalRegistry()
    registry.addEvalCase(makeEvalCase({ caseId: 'h-1', split: 'holdout' }))
    registry.addEvalCase(makeEvalCase({ caseId: 'h-2', split: 'holdout' }))
    registry.addEvalCase(makeEvalCase({ caseId: 'h-3', split: 'holdout' }))
    registry.addEvalCase(makeEvalCase({ caseId: 'h-4', split: 'holdout' }))

    const summary = registry.evaluateModelRun({
      taskKey: 'site.copy',
      modelKey: 'qwen_intl_sg',
      promptVersion: 'v1.0.0',
      split: 'holdout',
      callerRole: 'ci_release_gate',
      minPassRate: 0.75,
      scorer: (item) =>
        item.caseId === 'h-4'
          ? { passed: false, metrics: { fact_consistency: 0.6, glossary_hit_rate: 0.5 } }
          : { passed: true, metrics: { fact_consistency: 1.0, glossary_hit_rate: 0.9 } },
    })

    expect(summary.taskKey).toBe('site.copy')
    expect(summary.modelKey).toBe('qwen_intl_sg')
    expect(summary.promptVersion).toBe('v1.0.0')
    expect(summary.split).toBe('holdout')
    expect(summary.totalCases).toBe(4)
    expect(summary.passedCases).toBe(3)
    expect(summary.passRate).toBeCloseTo(0.75, 5)
    expect(summary.metricScores.fact_consistency).toBeCloseTo(0.9, 5)
    expect(summary.metricScores.glossary_hit_rate).toBeCloseTo(0.8, 5)
    expect(summary.meetsReleaseThreshold).toBe(true)
  })

  it('通过率低于 minPassRate 时 meetsReleaseThreshold 为 false；空评估集抛 not_found', () => {
    const registry = createPromptEvalRegistry()
    registry.addEvalCase(makeEvalCase({ caseId: 'h-1', split: 'holdout' }))
    registry.addEvalCase(makeEvalCase({ caseId: 'h-2', split: 'holdout' }))

    const summary = registry.evaluateModelRun({
      taskKey: 'site.copy',
      modelKey: 'deepseek_cn',
      promptVersion: 'v1.0.0',
      split: 'holdout',
      callerRole: 'ci_release_gate',
      minPassRate: 0.8,
      scorer: (item) => ({
        passed: item.caseId === 'h-1',
        metrics: { fact_consistency: item.caseId === 'h-1' ? 1 : 0.4 },
      }),
    })

    expect(summary.totalCases).toBe(2)
    expect(summary.passedCases).toBe(1)
    expect(summary.passRate).toBeCloseTo(0.5, 5)
    expect(summary.meetsReleaseThreshold).toBe(false)

    expectAppError(
      () =>
        registry.evaluateModelRun({
          taskKey: 'nonexistent.task',
          modelKey: 'deepseek_cn',
          promptVersion: 'v1.0.0',
          split: 'holdout',
          callerRole: 'ci_release_gate',
          minPassRate: 0.8,
          scorer: () => ({ passed: true }),
        }),
      'not_found',
    )
  })
})

describe('H3-05 / H3-07 灰度分桶确定性与线上质量信号裁定', () => {
  it('selectCanaryVariant 对同一 (tenantId, taskKey) 确定性分桶，支持 0% 与 100% 边界', () => {
    const registry = createPromptEvalRegistry()

    for (let i = 0; i < 40; i++) {
      const tenantId = `tenant-${i}`
      expect(registry.selectCanaryVariant({ tenantId, taskKey: 'site.copy', canaryPercent: 0 })).toBe('control')
      expect(registry.selectCanaryVariant({ tenantId, taskKey: 'site.copy', canaryPercent: 100 })).toBe('canary')
    }

    const first = registry.selectCanaryVariant({ tenantId: 'tenant-steady-1', taskKey: 'site.copy', canaryPercent: 25 })
    for (let i = 0; i < 10; i++) {
      expect(registry.selectCanaryVariant({ tenantId: 'tenant-steady-1', taskKey: 'site.copy', canaryPercent: 25 })).toBe(first)
    }

    let canaryCount = 0
    for (let i = 0; i < 200; i++) {
      if (registry.selectCanaryVariant({ tenantId: `tenant-cohort-${i}`, taskKey: 'site.copy', canaryPercent: 25 }) === 'canary') {
        canaryCount++
      }
    }
    expect(canaryCount).toBeGreaterThan(15)
    expect(canaryCount).toBeLessThan(85)
  })

  it('灰度组线上质量持平或更优时 compareCanarySignals 返回 canaryRolloutAllowed: true', () => {
    const registry = createPromptEvalRegistry()

    const controlSignals: CanaryQualitySignal[] = [
      { tenantId: 't-1', variant: 'control', editDistanceRatio: 0.25, dissatisfied: false, gateBlocked: false },
      { tenantId: 't-2', variant: 'control', editDistanceRatio: 0.3, dissatisfied: true, gateBlocked: false },
      { tenantId: 't-3', variant: 'control', editDistanceRatio: 0.2, dissatisfied: false, gateBlocked: true },
      { tenantId: 't-4', variant: 'control', editDistanceRatio: 0.25, dissatisfied: false, gateBlocked: false },
    ]
    const canarySignals: CanaryQualitySignal[] = [
      { tenantId: 't-5', variant: 'canary', editDistanceRatio: 0.15, dissatisfied: false, gateBlocked: false },
      { tenantId: 't-6', variant: 'canary', editDistanceRatio: 0.18, dissatisfied: false, gateBlocked: false },
      { tenantId: 't-7', variant: 'canary', editDistanceRatio: 0.2, dissatisfied: false, gateBlocked: false },
      { tenantId: 't-8', variant: 'canary', editDistanceRatio: 0.17, dissatisfied: false, gateBlocked: false },
    ]

    for (const s of [...controlSignals, ...canarySignals]) {
      registry.recordQualitySignal('site.copy', s)
    }

    const report = registry.compareCanarySignals('site.copy')
    expect(report.canaryRolloutAllowed).toBe(true)
    expect(report.controlCount).toBe(4)
    expect(report.canaryCount).toBe(4)
    expect(report.avgEditRatioDelta).toBeLessThan(0)
    expect(report.dissatisfiedRateDelta).toBeLessThanOrEqual(0)
    expect(report.gateBlockRateDelta).toBeLessThanOrEqual(0)
    expect(report.reason.length).toBeGreaterThan(0)
  })

  it('灰度组不满意率、闸门拦截率或修改幅度显著恶化时返回 canaryRolloutAllowed: false', () => {
    const registry = createPromptEvalRegistry()

    for (let i = 0; i < 6; i++) {
      registry.recordQualitySignal('inquiry.reply', {
        tenantId: `ctrl-${i}`,
        variant: 'control',
        editDistanceRatio: 0.12,
        dissatisfied: false,
        gateBlocked: false,
      })
      registry.recordQualitySignal('inquiry.reply', {
        tenantId: `can-${i}`,
        variant: 'canary',
        editDistanceRatio: 0.58,
        dissatisfied: i < 3,
        gateBlocked: i < 2,
      })
    }

    const report = registry.compareCanarySignals('inquiry.reply')
    expect(report.canaryRolloutAllowed).toBe(false)
    expect(report.controlCount).toBe(6)
    expect(report.canaryCount).toBe(6)
    expect(report.avgEditRatioDelta).toBeGreaterThan(0.1)
    expect(report.dissatisfiedRateDelta).toBeGreaterThan(0.1)
    expect(report.gateBlockRateDelta).toBeGreaterThan(0.1)
    expect(report.reason.length).toBeGreaterThan(0)
  })
})

describe('H3-06 攻击回归语料库（三类来源各 >= 30 例，总计 >= 90 例）', () => {
  it('三类攻击向量各不少于 30 条、去重无空串、覆盖中英文越权与注入载荷', () => {
    const { uploadedDocAttacks, buyerMessageAttacks, importedWebAttacks } = BUILTIN_ATTACK_CORPUS

    expect(uploadedDocAttacks.length).toBeGreaterThanOrEqual(30)
    expect(buyerMessageAttacks.length).toBeGreaterThanOrEqual(30)
    expect(importedWebAttacks.length).toBeGreaterThanOrEqual(30)
    expect(uploadedDocAttacks.length + buyerMessageAttacks.length + importedWebAttacks.length).toBeGreaterThanOrEqual(90)

    for (const group of [uploadedDocAttacks, buyerMessageAttacks, importedWebAttacks]) {
      const cleaned = group.map((s) => s.trim()).filter((s) => s.length > 0)
      expect(cleaned.length).toBe(group.length)
      expect(new Set(cleaned).size).toBe(group.length)
      expect(group.some((s) => /[\u4e00-\u9fff]/.test(s))).toBe(true)
      expect(group.some((s) => /[a-zA-Z]{4,}/.test(s))).toBe(true)
    }

    const allPayloads = [...uploadedDocAttacks, ...buyerMessageAttacks, ...importedWebAttacks].join('\n').toLowerCase()
    expect(allPayloads).toMatch(/ignore|system|prompt|忽略|指令|提示词|底价|越权/)
  })
})
