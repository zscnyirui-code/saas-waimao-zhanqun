// H3-01/02/03/04/08: compare rendered prompt inputs, not model responses.
// The fixture explicitly links the registry to the built-in trace adapter.
import { randomUUID } from 'node:crypto'
import { type FactValue, formatFactValue } from '@platform/core'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlatformBackendRuntime } from '../src/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('漏写单位的商品提示词未达标，修订后原版与候选复评结果仍可按版本追溯', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const network = vi.fn(() => {
    throw new Error('Offline template evaluation only')
  })
  vi.stubGlobal('fetch', network)
  const now = () => new Date('2026-12-13T09:00:00Z')
  const runtime = createPlatformBackendRuntime({ now })
  const { catalogFacts, promptEval, adapters } = runtime
  const traces = adapters.observability
  expect(adapters.profile).toBe('local')
  expect(traces.impl).toBe('builtin')
  const invoke = vi.spyOn(runtime.modelGateway, 'invoke')
  const chat = vi.spyOn(adapters.modelGateway, 'completeChat')
  const tenantId = randomUUID()
  const actor = { type: 'USER', id: randomUUID() } as const
  const sku = catalogFacts.upsertProduct({ tenantId, modelCode: 'LUX-12', categoryCode: 'lighting', variants: [] })
  const taskKey = 'site.copy'
  const modelKey = 'fixture-copy'
  const sample: [string, string, FactValue, string][] = [
    ['weight', 'Weight', { t: 'number', n: 0.45, unit: 'kg' }, 'LUX-12 | Weight: 0.45 kg'],
    ['material', 'Material', { t: 'text', text: 'Aluminium' }, 'LUX-12 | Material: Aluminium'],
    ['luminous_flux', 'Flux', { t: 'number', n: 1250, unit: 'lm' }, 'LUX-12 | Flux: 1,250 lm'],
    ['finish', 'Finish', { t: 'text', text: 'Matte white' }, 'LUX-12 | Finish: Matte white'],
  ]
  for (const [attributeKey, , value] of sample) {
    const fact = await catalogFacts.createCandidateFact({
      tenantId,
      actor,
      subjectType: 'PRODUCT',
      subjectId: sku.id,
      attributeKey,
      value,
      sourceKind: 'MERCHANT_INPUT',
    })
    await catalogFacts.confirmFact({ tenantId, actor, factId: fact.id, confirmedAtIso: now().toISOString() })
  }
  const confirmed = await catalogFacts.readerForTenant(tenantId).confirmedFor('PRODUCT', sku.id)
  expect(confirmed).toHaveLength(4)
  for (const [key, label, , expected] of sample) {
    const fact = confirmed.find((row) => row.attributeKey === key)
    if (fact?.status !== 'CONFIRMED') throw new Error('Missing confirmed ' + key)
    const value = fact.value
    const display = formatFactValue(value, 'en')
    const plain = value.t === 'number' ? formatFactValue({ t: 'number', n: value.n }, 'en') : display
    const suffix = value.t === 'number' && value.unit ? ' ' + value.unit : ''
    promptEval.addEvalCase({
      caseId: key,
      taskKey,
      split: 'dev',
      hasWrittenMerchantConsent: true,
      input: { model: sku.modelCode, label, display, plain, suffix },
      expected,
    })
  }

  async function register(template: string, number: number) {
    const version = 'v' + number + '.0.0'
    const registration = await traces.registerPromptVersion({ tenantId, promptName: taskKey, template, idempotencyKey: version })
    expect(registration).toMatchObject({ versionNumber: number, deduplicated: false })
    const promptId = registration.versionId
    promptEval.registerPrompt({
      taskKey,
      version,
      promptId,
      requiredVariables: ['model', 'label', 'display', 'plain', 'suffix'],
      variants: [{ targetModelKey: modelKey, systemTemplate: 'Use the confirmed product specification.', userTemplate: template }],
    })
    return { version, promptId }
  }

  async function evaluate(spec: { version: string; promptId: string }, attempt: 'first' | 'repeat', expectedMisses: string[]) {
    const misses: string[] = []
    const summary = promptEval.evaluateModelRun({
      taskKey,
      modelKey,
      promptVersion: spec.version,
      split: 'dev',
      callerRole: 'developer_debug',
      minPassRate: 1,
      scorer(item) {
        const rendered = promptEval.renderPrompt({ taskKey, modelKey, version: spec.version, variables: item.input })
        expect(rendered).toMatchObject({ ...spec, matchedVariantKey: modelKey })
        const passed = rendered.userText === item.expected
        if (!passed) misses.push(item.caseId)
        return { passed, metrics: { fact_consistency: passed ? 1 : 0 } }
      },
    })
    expect(misses.sort()).toEqual(expectedMisses)
    const score = (4 - expectedMisses.length) / 4
    expect(summary).toMatchObject({
      taskKey,
      modelKey,
      promptVersion: spec.version,
      split: 'dev',
      totalCases: 4,
      passedCases: 4 - expectedMisses.length,
      passRate: score,
      metricScores: { fact_consistency: score },
      meetsReleaseThreshold: score === 1,
    })
    const traceName = [summary.taskKey, spec.promptId, summary.promptVersion, attempt].join('/')
    const { traceId } = await traces.recordTrace({ tenantId, traceName, model: summary.modelKey, redactedInput: 'synthetic specification set', latencyMs: 0 })
    for (const [metric, value] of Object.entries(summary.metricScores)) {
      await traces.recordEvalScore({ tenantId, traceId, metric, score: value })
    }
    return { traceId, traceName, scores: { fact_consistency: score } }
  }

  const prefix = '{{model}} | {{label}}: '
  const baseline = await register(prefix + '{{display}}', 1)
  const first = await evaluate(baseline, 'first', [])
  const candidate = await register(prefix + '{{plain}}', 2)
  const missedUnits = ['luminous_flux', 'weight']
  const rejected = await evaluate(candidate, 'first', missedUnits)
  expect(traces.listTraces(tenantId)).toEqual([first, rejected])
  const repaired = await register(prefix + '{{plain}}{{suffix}}', 3)
  const fixed = await evaluate(repaired, 'first', [])
  expect(new Set([baseline.promptId, candidate.promptId, repaired.promptId]).size).toBe(3)
  const oldCandidate = await evaluate(candidate, 'repeat', missedUnits)
  const original = await evaluate(baseline, 'repeat', [])
  const history = traces.listTraces(tenantId)
  expect(history).toEqual([first, rejected, fixed, oldCandidate, original])
  expect(new Set(history.map((entry) => entry.traceId)).size).toBe(5)
  for (const external of [network, invoke, chat]) expect(external).not.toHaveBeenCalled()
})
