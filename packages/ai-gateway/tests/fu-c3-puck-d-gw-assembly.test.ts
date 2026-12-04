// FU-C3-PUCK-D-GW 第一批验收（规格 docs/engineering/FU-C3-PUCK-D-GW-SPEC.md §2.3、§3、§3.1、§3.2、§4）：
// 纯装配层 runtime-assembly.ts（快照 → GatewayRuntimeContext；按请求装配的 ModelGateway；延迟扣费的 WalletGate）。
// 由非实现方编写并锁定，实现者不得修改。
//
// 本文件只用内存里的假存储（GatewayRuntimeStore）与假传输（LlmTransport），不连库、不是真实模型集成。
// 新模块在实现之前不存在：用动态 import，让每条用例各自失败，而不是整个文件加载失败。
//
// 假设（规格没写死的地方）：
// - TASK_CATEGORY_BY_TASK_KEY 第一批恰好只有 { 'site.patch': 'SITE_EDIT_ASSISTANT' }（规格 §2.3 原话“第一批只有”）。
// - 任务键不在映射表里时，loadSnapshot 收到的 taskCategory 为 null。
// - buildRuntimeContext 给出的 endpoints / providerPolicies / eligibilities 都以键（端点 key、供应商代码）为 Map 的键。
// - taskCapMicros 为空时，spendProtection.taskDailyCapMicrosUsd 为 undefined（不填）。
// - 第 3.2 节的前置拒绝按规格列出的顺序判定：两条同时不满足时，抛排在前面的那一条的错误码。
// - “前置拒绝”时传输层 0 调用、recordCall 0 调用；loadSnapshot 是否被调用不作要求。
// - recordCall 抛错时 invoke 原样抛出同一个错误码，不返回模型输出。

import { AppError, applyMarkup, type ModelGateway, type ModelRequest, tokenCostMicros } from '@platform/core'
import { describe, expect, it } from 'vitest'
import type { GatewayRuntimeContext, LlmTransport, ModelCallRecord, TransportCompletionRequest, TransportCompletionResult } from '../src/types.ts'

// ---------------------------------------------------------------- 被测模块（动态加载）

type Snapshot = Record<string, unknown> & {
  tenantId: string
  todayUtc: string
  loadedAt: string
  tenantStatus: string
  taskCategory: string | null
  priceList: { id: string; markupBps: number } | null
  endpoints: EndpointRow[]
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

interface EndpointRow {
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

interface Store {
  loadSnapshot(input: { taskKey: string; taskCategory: string | null; idempotencyKey: string }): Promise<Snapshot>
  recordCall(input: { record: ModelCallRecord; snapshot: Snapshot }): Promise<{ modelCallId: string; charged: boolean }>
}

interface AssemblyModule {
  TASK_CATEGORY_BY_TASK_KEY: Readonly<Record<string, string>>
  PLATFORM_CAP_NOT_EVALUATED: number
  buildRuntimeContext(
    snapshot: Snapshot,
    request: Pick<ModelRequest, 'taskKey' | 'dataLevel'>,
    parts: { transport: LlmTransport; walletGate: unknown; onCallRecorded: (r: ModelCallRecord) => Promise<void> },
  ): GatewayRuntimeContext
  createStoreBackedGateway(deps: { store: Store | (() => Promise<Store>); transport: LlmTransport }): ModelGateway
}

async function mod(): Promise<AssemblyModule> {
  const m = (await import('../src/runtime-assembly.ts')) as unknown as Partial<AssemblyModule>
  for (const k of ['buildRuntimeContext', 'createStoreBackedGateway'] as const) {
    if (typeof m[k] !== 'function') throw new Error(`runtime-assembly.ts 没有导出函数 ${k}`)
  }
  return m as AssemblyModule
}

// ---------------------------------------------------------------- 夹具

const TENANT = '11111111-1111-4111-8111-111111111111'
const OWNER = '22222222-2222-4222-8222-222222222222'

const OUT = { ops: [], summary: 'ok' }
const SCHEMA = {
  type: 'object',
  required: ['ops', 'summary'],
  additionalProperties: false,
  properties: { ops: { type: 'array' }, summary: { type: 'string' } },
}

function endpoint(over: Partial<EndpointRow> & { key: string }): EndpointRow {
  return {
    id: `id-${over.key}`,
    provider: 'gwtopen',
    model: `model-${over.key}`,
    restrictionClass: 'OPEN',
    dataRegion: 'SG',
    modalities: ['TEXT', 'VISION'],
    contextWindowTokens: 128_000,
    enabled: true,
    trainsOnData: false,
    retentionDays: 0,
    zeroRetentionEnabled: true,
    price: {
      priceItemId: `pi-${over.key}`,
      unit: 'TOKEN',
      inputCostPerMtokMicros: 1_000_000,
      outputCostPerMtokMicros: 2_000_000,
      cachedCostPerMtokMicros: 500_000,
      unitCostMicros: null,
    },
    evaluation: { passed: true, score: 87, threshold: 80 },
    ...over,
  }
}

function snapshot(over: Partial<Snapshot> = {}): Snapshot {
  return {
    tenantId: TENANT,
    todayUtc: '2026-12-04',
    loadedAt: '2026-12-04 08:00:00.123456+00',
    tenantStatus: 'ACTIVE',
    taskCategory: 'SITE_EDIT_ASSISTANT',
    priceList: { id: 'pl-1', markupBps: 2500 },
    endpoints: [
      endpoint({ key: 'ep-open' }),
      endpoint({
        key: 'ep-open-b',
        provider: 'gwtopenb',
        dataRegion: 'US',
        price: {
          priceItemId: 'pi-b',
          unit: 'TOKEN',
          inputCostPerMtokMicros: 3_000_000,
          outputCostPerMtokMicros: 4_000_000,
          cachedCostPerMtokMicros: null,
          unitCostMicros: null,
        },
      }),
      endpoint({ key: 'ep-cn', provider: 'gwtcn', restrictionClass: 'CN_HOSTED', dataRegion: 'CN' }),
      endpoint({ key: 'ep-rv', provider: 'gwtrv', restrictionClass: 'RESTRICTED_VENDOR', dataRegion: 'US' }),
    ],
    providerPolicies: [{ provider: 'gwtrv', supportedCountries: ['VN'], criteria: ['USER_LOCATION'] }],
    eligibilities: [],
    cnConsent: null,
    choice: { source: 'PRESET_STANDARD', primaryEndpointKey: 'ep-open', fallbackEndpointKey: null },
    gatewayKeys: [
      { scope: 'CN', externalKeyId: 'vk-cn-1', allowedEndpointKeys: ['ep-cn'], status: 'ACTIVE' },
      { scope: 'OVERSEAS', externalKeyId: 'vk-os-1', allowedEndpointKeys: ['ep-open', 'ep-open-b', 'ep-rv'], status: 'ACTIVE' },
    ],
    spend: { tenantCapMicros: 10_000_000, tenantSpentMicros: 0, taskCapMicros: null, taskSpentMicros: 0 },
    promptVersion: { promptKey: 'site.patch', version: 3 },
    wallet: { currency: 'USD', availableMicros: 50_000_000, fxRateId: null },
    duplicateCall: false,
    ...over,
  }
}

interface FakeStore extends Store {
  loads: { taskKey: string; taskCategory: string | null; idempotencyKey: string }[]
  records: { record: ModelCallRecord; snapshot: Snapshot }[]
}

function fakeStore(snap: Snapshot | (() => Snapshot), opts: { recordError?: unknown } = {}): FakeStore {
  const loads: FakeStore['loads'] = []
  const records: FakeStore['records'] = []
  return {
    loads,
    records,
    async loadSnapshot(input) {
      loads.push({ ...input })
      return typeof snap === 'function' ? snap() : structuredClone(snap)
    },
    async recordCall(input) {
      records.push({ record: structuredClone(input.record), snapshot: input.snapshot })
      if (opts.recordError !== undefined) throw opts.recordError
      return { modelCallId: `mc-${records.length}`, charged: input.record.chargedMicrosUsd > 0 }
    },
  }
}

type Usage = TransportCompletionResult['usage']
const USAGE: Usage = { inputTokens: 1000, outputTokens: 500, cachedTokens: 200 }

function fakeTransport(
  respond: (req: TransportCompletionRequest, n: number) => TransportCompletionResult | Promise<TransportCompletionResult> = () => ({
    rawText: JSON.stringify(OUT),
    parsedJson: OUT,
    usage: USAGE,
  }),
): LlmTransport & { calls: TransportCompletionRequest[] } {
  const calls: TransportCompletionRequest[] = []
  return {
    calls,
    async complete(req) {
      calls.push(structuredClone(req))
      return respond(req, calls.length)
    },
  }
}

function request(over: Partial<ModelRequest> = {}): ModelRequest {
  return {
    taskKey: 'site.patch',
    dataLevel: 'INTERNAL',
    modality: 'TEXT',
    variables: { instruction: 'x', page: '{}' },
    outputSchema: SCHEMA,
    initiator: { kind: 'MEMBER', country: null },
    idempotencyKey: 'wf:00000000-0000-4000-8000-000000000001:propose',
    maxOutputTokens: 4000,
    ...over,
  }
}

async function expectCode(p: Promise<unknown>, code: string): Promise<AppError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  )
  expect(err, `应当抛出 AppError(${code})`).toBeInstanceOf(AppError)
  expect((err as AppError).code).toBe(code)
  return err as AppError
}

const noopParts = () => ({
  transport: fakeTransport(),
  walletGate: { available: async () => null },
  onCallRecorded: async () => undefined,
})

const rawCost = (u: Usage, inP: number, outP: number, cachedP: number) =>
  tokenCostMicros(u.inputTokens, inP) + tokenCostMicros(u.outputTokens, outP) + tokenCostMicros(u.cachedTokens, cachedP)

// ---------------------------------------------------------------- 0. 常量

describe('GW-P0 导出常量', () => {
  it('TASK_CATEGORY_BY_TASK_KEY 第一批只有 site.patch → SITE_EDIT_ASSISTANT', async () => {
    const m = await mod()
    expect({ ...m.TASK_CATEGORY_BY_TASK_KEY }).toEqual({ 'site.patch': 'SITE_EDIT_ASSISTANT' })
  })

  it('PLATFORM_CAP_NOT_EVALUATED = Number.MAX_SAFE_INTEGER', async () => {
    const m = await mod()
    expect(m.PLATFORM_CAP_NOT_EVALUATED).toBe(Number.MAX_SAFE_INTEGER)
  })

  it('自检：夹具的成本算式（1000/500/200 token，单价 1/2/0.5 美元每百万）= 2100 micros，加价 25% 后 2625', () => {
    expect(rawCost(USAGE, 1_000_000, 2_000_000, 500_000)).toBe(2100)
    expect(applyMarkup(2100, 2500)).toBe(2625)
  })
})

// ---------------------------------------------------------------- 1. buildRuntimeContext

describe('GW-P1 buildRuntimeContext：快照 → GatewayRuntimeContext（§3、§3.1）', () => {
  it('租户、日期、加价率取自快照；transport、walletGate、onCallRecorded 原样挂上', async () => {
    const m = await mod()
    const parts = noopParts()
    const ctx = m.buildRuntimeContext(snapshot(), { taskKey: 'site.patch', dataLevel: 'INTERNAL' }, parts)
    expect(ctx.tenantId).toBe(TENANT)
    expect(ctx.today).toBe('2026-12-04')
    expect(ctx.markupBps).toBe(2500)
    expect(ctx.transport).toBe(parts.transport)
    expect(ctx.walletGate).toBe(parts.walletGate)
    expect(ctx.onCallRecorded).toBe(parts.onCallRecorded)
  })

  it('没有生效价目表：endpoints 为空 Map、markupBps 不传', async () => {
    const m = await mod()
    const ctx = m.buildRuntimeContext(snapshot({ priceList: null }), { taskKey: 'site.patch', dataLevel: 'INTERNAL' }, noopParts())
    expect(ctx.endpoints.size).toBe(0)
    expect(ctx.markupBps).toBeUndefined()
  })

  it('端点类别映射：OPEN→OPEN_OFFSHORE、CN_HOSTED→CN_DIRECT、RESTRICTED_VENDOR→RESTRICTED；别的值与未定价的端点丢弃', async () => {
    const m = await mod()
    const snap = snapshot({
      endpoints: [
        endpoint({ key: 'a', restrictionClass: 'OPEN' }),
        endpoint({ key: 'b', restrictionClass: 'CN_HOSTED', dataRegion: 'CN' }),
        endpoint({ key: 'c', restrictionClass: 'RESTRICTED_VENDOR' }),
        endpoint({ key: 'd', restrictionClass: 'WEIRD' }),
        endpoint({ key: 'e', price: null }),
      ],
    })
    const ctx = m.buildRuntimeContext(snap, { taskKey: 'site.patch', dataLevel: 'INTERNAL' }, noopParts())
    expect([...ctx.endpoints.keys()].sort()).toEqual(['a', 'b', 'c'])
    expect(ctx.endpoints.get('a')?.category).toBe('OPEN_OFFSHORE')
    expect(ctx.endpoints.get('b')?.category).toBe('CN_DIRECT')
    expect(ctx.endpoints.get('c')?.category).toBe('RESTRICTED')
  })

  it('端点字段：同名列原样；价格取价目原价；缓存价为空时按输入原价；上下文为空按 0', async () => {
    const m = await mod()
    const snap = snapshot({
      endpoints: [
        endpoint({
          key: 'p',
          provider: 'gwtopenb',
          model: 'mm-1',
          dataRegion: 'US',
          modalities: ['TEXT'],
          contextWindowTokens: null,
          enabled: false,
          price: {
            priceItemId: 'pi-p',
            unit: 'TOKEN',
            inputCostPerMtokMicros: 3_000_000,
            outputCostPerMtokMicros: 4_000_000,
            cachedCostPerMtokMicros: null,
            unitCostMicros: null,
          },
        }),
      ],
    })
    const ep = m.buildRuntimeContext(snap, { taskKey: 'site.patch', dataLevel: 'INTERNAL' }, noopParts()).endpoints.get('p')
    expect(ep).toBeDefined()
    expect(ep?.key).toBe('p')
    expect(ep?.provider).toBe('gwtopenb')
    expect(ep?.model).toBe('mm-1')
    expect(ep?.dataRegion).toBe('US')
    expect([...(ep?.modalities ?? [])]).toEqual(['TEXT'])
    expect(ep?.enabled).toBe(false)
    expect(ep?.contextWindow).toBe(0)
    expect(ep?.inputPricePerMillionMicros).toBe(3_000_000)
    expect(ep?.outputPricePerMillionMicros).toBe(4_000_000)
    expect(ep?.cachedPricePerMillionMicros).toBe(3_000_000)
  })

  it('按张 / 按秒计价：unitPriceMicrosUsd 取 unit_cost，三个 token 价为 0', async () => {
    const m = await mod()
    const snap = snapshot({
      endpoints: [
        endpoint({
          key: 'img',
          price: {
            priceItemId: 'pi-i',
            unit: 'IMAGE',
            inputCostPerMtokMicros: null,
            outputCostPerMtokMicros: null,
            cachedCostPerMtokMicros: null,
            unitCostMicros: 40_000,
          },
        }),
        endpoint({
          key: 'vid',
          price: {
            priceItemId: 'pi-v',
            unit: 'VIDEO_SECOND',
            inputCostPerMtokMicros: null,
            outputCostPerMtokMicros: null,
            cachedCostPerMtokMicros: null,
            unitCostMicros: 70_000,
          },
        }),
      ],
    })
    const ctx = m.buildRuntimeContext(snap, { taskKey: 'site.patch', dataLevel: 'INTERNAL' }, noopParts())
    for (const [k, unit] of [
      ['img', 40_000],
      ['vid', 70_000],
    ] as const) {
      const ep = ctx.endpoints.get(k)
      expect(ep?.unitPriceMicrosUsd).toBe(unit)
      expect(ep?.inputPricePerMillionMicros).toBe(0)
      expect(ep?.outputPricePerMillionMicros).toBe(0)
      expect(ep?.cachedPricePerMillionMicros).toBe(0)
    }
  })

  it('结构化输出能力 = 本类别最近评估通过；evalScores 只在有评估时填 { 任务键: 分数 }', async () => {
    const m = await mod()
    const snap = snapshot({
      endpoints: [
        endpoint({ key: 'pass', evaluation: { passed: true, score: 91, threshold: 80 } }),
        endpoint({ key: 'fail', evaluation: { passed: false, score: 70, threshold: 80 } }),
        endpoint({ key: 'none', evaluation: null }),
      ],
    })
    const ctx = m.buildRuntimeContext(snap, { taskKey: 'site.patch', dataLevel: 'INTERNAL' }, noopParts())
    expect(ctx.endpoints.get('pass')?.supportsStructuredOutput).toBe(true)
    expect(ctx.endpoints.get('pass')?.evalScores).toEqual({ 'site.patch': 91 })
    expect(ctx.endpoints.get('fail')?.supportsStructuredOutput).toBe(false)
    expect(ctx.endpoints.get('fail')?.evalScores).toEqual({ 'site.patch': 70 })
    expect(ctx.endpoints.get('none')?.supportsStructuredOutput).toBe(false)
    expect(ctx.endpoints.get('none')?.evalScores).toBeUndefined()
  })

  it('条款没核对过（为空）按最不利：用于训练、未开零保留、保留天数取最大安全整数', async () => {
    const m = await mod()
    const snap = snapshot({
      endpoints: [
        endpoint({ key: 'unk', trainsOnData: null, zeroRetentionEnabled: null, retentionDays: null }),
        endpoint({ key: 'ok', trainsOnData: false, zeroRetentionEnabled: true, retentionDays: 0 }),
      ],
    })
    const ctx = m.buildRuntimeContext(snap, { taskKey: 'site.patch', dataLevel: 'INTERNAL' }, noopParts())
    expect(ctx.endpoints.get('unk')?.terms).toEqual({ usedForTraining: true, zeroRetentionEnabled: false, retentionDays: Number.MAX_SAFE_INTEGER })
    expect(ctx.endpoints.get('ok')?.terms).toEqual({ usedForTraining: false, zeroRetentionEnabled: true, retentionDays: 0 })
  })

  it('供应商政策：criteria 含 ENTITY_LOCATION / OWNERSHIP_CONTROL 时对应开关为真', async () => {
    const m = await mod()
    const snap = snapshot({
      providerPolicies: [
        { provider: 'p1', supportedCountries: ['VN', 'SG'], criteria: ['USER_LOCATION'] },
        { provider: 'p2', supportedCountries: [], criteria: ['ENTITY_LOCATION', 'OWNERSHIP_CONTROL'] },
      ],
    })
    const ctx = m.buildRuntimeContext(snap, { taskKey: 'site.patch', dataLevel: 'INTERNAL' }, noopParts())
    expect(ctx.providerPolicies.get('p1')).toEqual({
      provider: 'p1',
      supportedCountries: ['VN', 'SG'],
      checksIncorporationCountry: false,
      checksBeneficialOwnerCountry: false,
    })
    expect(ctx.providerPolicies.get('p2')).toEqual({
      provider: 'p2',
      supportedCountries: [],
      checksIncorporationCountry: true,
      checksBeneficialOwnerCountry: true,
    })
  })

  it('资格：status 与复核日原样映射；没有记录即空 Map', async () => {
    const m = await mod()
    const ctx = m.buildRuntimeContext(
      snapshot({ eligibilities: [{ provider: 'gwtrv', status: 'ELIGIBLE', reviewDueOn: '2027-01-01' }] }),
      { taskKey: 'site.patch', dataLevel: 'INTERNAL' },
      noopParts(),
    )
    expect(ctx.eligibilities.get('gwtrv')).toEqual({ provider: 'gwtrv', status: 'ELIGIBLE', reviewDueDate: '2027-01-01' })
    expect(m.buildRuntimeContext(snapshot(), { taskKey: 'site.patch', dataLevel: 'INTERNAL' }, noopParts()).eligibilities.size).toBe(0)
  })

  it('同意书按本次请求的数据级别过滤：级别不在 data_levels 里时为 null；在时映射成网关快照', async () => {
    const m = await mod()
    const consent = { signedBy: OWNER, docVersion: 'cn-consent-v2', dataLevels: ['INTERNAL'], providers: ['gwtcn'] }
    const snap = snapshot({ cnConsent: consent })
    expect(m.buildRuntimeContext(snap, { taskKey: 'site.patch', dataLevel: 'INTERNAL' }, noopParts()).cnConsent).toEqual({
      active: true,
      signedByOwnerId: OWNER,
      version: 'cn-consent-v2',
      providers: ['gwtcn'],
    })
    expect(m.buildRuntimeContext(snap, { taskKey: 'site.patch', dataLevel: 'PERSONAL' }, noopParts()).cnConsent).toBeNull()
    expect(m.buildRuntimeContext(snapshot({ cnConsent: null }), { taskKey: 'site.patch', dataLevel: 'INTERNAL' }, noopParts()).cnConsent).toBeNull()
  })

  it('选型：有选择时给主备端点键、不带 minEvalScore；没有时 null', async () => {
    const m = await mod()
    const ctx = m.buildRuntimeContext(
      snapshot({ choice: { source: 'TENANT', primaryEndpointKey: 'ep-open-b', fallbackEndpointKey: 'ep-open' } }),
      { taskKey: 'site.patch', dataLevel: 'INTERNAL' },
      noopParts(),
    )
    const c = ctx.choiceForTask('site.patch')
    expect(c?.primaryEndpointKey).toBe('ep-open-b')
    expect(c?.fallbackEndpointKey).toBe('ep-open')
    expect(c?.minEvalScore).toBeUndefined()
    expect(
      m.buildRuntimeContext(snapshot({ choice: null }), { taskKey: 'site.patch', dataLevel: 'INTERNAL' }, noopParts()).choiceForTask('site.patch'),
    ).toBeNull()
  })

  it('提示词版本：`${prompt_key}@${version}`；没有 ACTIVE 版本时抛 precondition_failed，不回落到默认版本', async () => {
    const m = await mod()
    const ctx = m.buildRuntimeContext(snapshot(), { taskKey: 'site.patch', dataLevel: 'INTERNAL' }, noopParts())
    expect(ctx.promptVersionForTask?.('site.patch')).toBe('site.patch@3')
    const none = m.buildRuntimeContext(snapshot({ promptVersion: null }), { taskKey: 'site.patch', dataLevel: 'INTERNAL' }, noopParts())
    expect(typeof none.promptVersionForTask).toBe('function')
    let err: unknown = null
    try {
      none.promptVersionForTask?.('site.patch')
    } catch (e) {
      err = e
    }
    expect(err).toBeInstanceOf(AppError)
    expect((err as AppError).code).toBe('precondition_failed')
  })

  it('虚拟密钥永远是对象：ACTIVE 的映射成键号与白名单；DISABLED 或缺失的一侧键号为空串、白名单为空', async () => {
    const m = await mod()
    const both = m.buildRuntimeContext(snapshot(), { taskKey: 'site.patch', dataLevel: 'INTERNAL' }, noopParts()).gatewayKeys
    expect(both).toBeDefined()
    expect(both?.cnKeyId).toBe('vk-cn-1')
    expect([...(both?.cnAllowedEndpoints ?? [])]).toEqual(['ep-cn'])
    expect(both?.offshoreKeyId).toBe('vk-os-1')
    expect([...(both?.offshoreAllowedEndpoints ?? [])].sort()).toEqual(['ep-open', 'ep-open-b', 'ep-rv'])

    const partial = m.buildRuntimeContext(
      snapshot({ gatewayKeys: [{ scope: 'OVERSEAS', externalKeyId: 'vk-os-x', allowedEndpointKeys: ['ep-open'], status: 'DISABLED' }] }),
      { taskKey: 'site.patch', dataLevel: 'INTERNAL' },
      noopParts(),
    ).gatewayKeys
    expect(partial).toBeDefined()
    expect(partial?.cnKeyId).toBe('')
    expect(partial?.cnAllowedEndpoints.size).toBe(0)
    expect(partial?.offshoreKeyId).toBe('')
    expect(partial?.offshoreAllowedEndpoints.size).toBe(0)

    const none = m.buildRuntimeContext(snapshot({ gatewayKeys: [] }), { taskKey: 'site.patch', dataLevel: 'INTERNAL' }, noopParts()).gatewayKeys
    expect(none).toBeDefined()
    expect(none?.cnKeyId).toBe('')
    expect(none?.offshoreKeyId).toBe('')
  })

  it('保护性上限：没有租户上限即 null；平台两项填哨兵值与 0；任务级上限只在有行时填', async () => {
    const m = await mod()
    const none = m.buildRuntimeContext(
      snapshot({ spend: { tenantCapMicros: null, tenantSpentMicros: 0, taskCapMicros: 5, taskSpentMicros: 0 } }),
      { taskKey: 'site.patch', dataLevel: 'INTERNAL' },
      noopParts(),
    )
    expect(none.spendProtection).toBeNull()

    const sp = m.buildRuntimeContext(
      snapshot({ spend: { tenantCapMicros: 10_000_000, tenantSpentMicros: 1234, taskCapMicros: null, taskSpentMicros: 99 } }),
      { taskKey: 'site.patch', dataLevel: 'INTERNAL' },
      noopParts(),
    ).spendProtection
    expect(sp?.tenantDailyCapMicrosUsd).toBe(10_000_000)
    expect(sp?.tenantSpentTodayMicrosUsd).toBe(1234)
    expect(sp?.platformDailyCapMicrosUsd).toBe(Number.MAX_SAFE_INTEGER)
    expect(sp?.platformSpentTodayMicrosUsd).toBe(0)
    expect(sp?.taskDailyCapMicrosUsd).toBeUndefined()

    const task = m.buildRuntimeContext(
      snapshot({ spend: { tenantCapMicros: 10_000_000, tenantSpentMicros: 0, taskCapMicros: 3000, taskSpentMicros: 2100 } }),
      { taskKey: 'site.patch', dataLevel: 'INTERNAL' },
      noopParts(),
    ).spendProtection
    expect(task?.taskDailyCapMicrosUsd).toBe(3000)
    expect(task?.taskSpentTodayMicrosUsd).toBe(2100)
  })
})

// ---------------------------------------------------------------- 2. createStoreBackedGateway 正常路径

describe('GW-P2 createStoreBackedGateway：正常路径', () => {
  it('一次 invoke：读一次快照（带任务类别与幂等键）、调一次传输、记一次调用；返回的费用是加价后的金额', async () => {
    const m = await mod()
    const store = fakeStore(snapshot())
    const tr = fakeTransport()
    const gw = m.createStoreBackedGateway({ store, transport: tr })
    const r = await gw.invoke(request({ idempotencyKey: 'k-happy' }))
    expect(store.loads).toEqual([{ taskKey: 'site.patch', taskCategory: 'SITE_EDIT_ASSISTANT', idempotencyKey: 'k-happy' }])
    expect(tr.calls).toHaveLength(1)
    expect(tr.calls[0]?.endpoint.key).toBe('ep-open')
    expect(tr.calls[0]?.virtualKeyId).toBe('vk-os-1')
    expect(tr.calls[0]?.promptVersion).toBe('site.patch@3')
    expect(r.output).toEqual(OUT)
    expect(r.endpointKey).toBe('ep-open')
    expect(r.promptVersion).toBe('site.patch@3')
    const raw = rawCost(USAGE, 1_000_000, 2_000_000, 500_000)
    expect(r.costMicrosUsd).toBe(applyMarkup(raw, 2500))
    expect(store.records).toHaveLength(1)
    const rec = store.records[0]!.record
    expect(rec.status).toBe('SUCCEEDED')
    expect(rec.idempotencyKey).toBe('k-happy')
    expect(rec.tenantId).toBe(TENANT)
    expect(rec.rawCostMicrosUsd).toBe(raw)
    expect(rec.chargedMicrosUsd).toBe(applyMarkup(raw, 2500))
    expect(rec.endpointKey).toBe('ep-open')
    expect(store.records[0]!.snapshot.tenantId).toBe(TENANT)
  })

  it('加价率取价目表（2500），不是网关默认的 3000', async () => {
    const m = await mod()
    const store = fakeStore(snapshot({ priceList: { id: 'pl-2', markupBps: 4000 } }))
    const r = await m.createStoreBackedGateway({ store, transport: fakeTransport() }).invoke(request())
    expect(r.costMicrosUsd).toBe(applyMarkup(2100, 4000))
    expect(r.costMicrosUsd).not.toBe(applyMarkup(2100, 3000))
  })

  it('缓存价为空的端点：缓存 token 按输入原价计', async () => {
    const m = await mod()
    const store = fakeStore(snapshot({ choice: { source: 'TENANT', primaryEndpointKey: 'ep-open-b', fallbackEndpointKey: null } }))
    const r = await m.createStoreBackedGateway({ store, transport: fakeTransport() }).invoke(request())
    const raw = rawCost(USAGE, 3_000_000, 4_000_000, 3_000_000)
    expect(raw).toBe(5600)
    expect(store.records[0]?.record.rawCostMicrosUsd).toBe(raw)
    expect(r.costMicrosUsd).toBe(applyMarkup(raw, 2500))
  })

  it('store 可以是返回存储的异步工厂', async () => {
    const m = await mod()
    const store = fakeStore(snapshot())
    let made = 0
    const gw = m.createStoreBackedGateway({
      store: async () => {
        made += 1
        return store
      },
      transport: fakeTransport(),
    })
    await gw.invoke(request({ idempotencyKey: 'k-f1' }))
    expect(made).toBeGreaterThanOrEqual(1)
    expect(store.records).toHaveLength(1)
  })

  it('每次 invoke 都重新读快照（不跨请求缓存）：同意书撤回后下一次即被拒', async () => {
    const m = await mod()
    let snap = snapshot({
      choice: { source: 'TENANT', primaryEndpointKey: 'ep-cn', fallbackEndpointKey: null },
      cnConsent: { signedBy: OWNER, docVersion: 'v1', dataLevels: ['INTERNAL'], providers: ['gwtcn'] },
    })
    const store = fakeStore(() => structuredClone(snap))
    const tr = fakeTransport()
    const gw = m.createStoreBackedGateway({ store, transport: tr })
    const r = await gw.invoke(request({ idempotencyKey: 'k-c1' }))
    expect(r.endpointKey).toBe('ep-cn')
    expect(tr.calls[0]?.virtualKeyId).toBe('vk-cn-1')
    snap = { ...snap, cnConsent: null }
    await expectCode(gw.invoke(request({ idempotencyKey: 'k-c2' })), 'consent_required')
    expect(store.loads).toHaveLength(2)
    expect(tr.calls).toHaveLength(1)
  })

  it('同意书只含 INTERNAL：境内端点 INTERNAL 通过、PERSONAL 抛 consent_required', async () => {
    const m = await mod()
    const snap = snapshot({
      choice: { source: 'TENANT', primaryEndpointKey: 'ep-cn', fallbackEndpointKey: null },
      cnConsent: { signedBy: OWNER, docVersion: 'v1', dataLevels: ['INTERNAL'], providers: ['gwtcn'] },
    })
    const tr = fakeTransport()
    const gw = m.createStoreBackedGateway({ store: fakeStore(snap), transport: tr })
    await gw.invoke(request({ idempotencyKey: 'k-i' }))
    await expectCode(gw.invoke(request({ idempotencyKey: 'k-p', dataLevel: 'PERSONAL' })), 'consent_required')
    expect(tr.calls).toHaveLength(1)
  })

  it('任务键不在映射表：loadSnapshot 收到 taskCategory=null，抛 not_found，传输 0 调用', async () => {
    const m = await mod()
    const store = fakeStore(snapshot({ taskCategory: null, choice: null }))
    const tr = fakeTransport()
    await expectCode(m.createStoreBackedGateway({ store, transport: tr }).invoke(request({ taskKey: 'inquiry.summarize' })), 'not_found')
    for (const l of store.loads) expect(l.taskCategory).toBeNull()
    expect(tr.calls).toHaveLength(0)
    expect(store.records).toHaveLength(0)
  })

  it('传输直接抛错、没有用量：记一条 FAILED、扣费为 0，invoke 抛 external_unavailable', async () => {
    const m = await mod()
    const store = fakeStore(snapshot())
    const tr = fakeTransport(() => {
      throw new Error('socket hang up')
    })
    await expectCode(m.createStoreBackedGateway({ store, transport: tr }).invoke(request()), 'external_unavailable')
    expect(store.records).toHaveLength(1)
    expect(store.records[0]?.record.status).toBe('FAILED')
    expect(store.records[0]?.record.chargedMicrosUsd).toBe(0)
  })

  it('recordCall 抛错：invoke 抛同一个错误码，不交付模型输出', async () => {
    const m = await mod()
    const store = fakeStore(snapshot(), { recordError: new AppError('insufficient_balance', 'wallet balance is insufficient') })
    const tr = fakeTransport()
    await expectCode(m.createStoreBackedGateway({ store, transport: tr }).invoke(request()), 'insufficient_balance')
    expect(tr.calls).toHaveLength(1)
  })
})

// ---------------------------------------------------------------- 3. 前置拒绝（§3.2）与余额闸（§4）

describe('GW-P3 前置拒绝：传输与记账都 0 调用', () => {
  const cases: { name: string; snap?: Partial<Snapshot>; req?: Partial<ModelRequest>; code: string }[] = [
    { name: '幂等键为空串', req: { idempotencyKey: '' }, code: 'invalid_input' },
    { name: '幂等键 201 个字符', req: { idempotencyKey: 'k'.repeat(201) }, code: 'invalid_input' },
    { name: '租户 SUSPENDED', snap: { tenantStatus: 'SUSPENDED' }, code: 'forbidden' },
    { name: '租户 CLOSED', snap: { tenantStatus: 'CLOSED' }, code: 'forbidden' },
    { name: '本租户已有同键的调用记录', snap: { duplicateCall: true }, code: 'idempotency_conflict' },
    { name: '非美元钱包没有汇率', snap: { wallet: { currency: 'MYR', availableMicros: 50_000_000, fxRateId: null } }, code: 'precondition_failed' },
    { name: 'modality = IMAGE', req: { modality: 'IMAGE' }, code: 'not_implemented' },
    { name: 'modality = VIDEO', req: { modality: 'VIDEO' }, code: 'not_implemented' },
    { name: 'modality = EMBEDDING', req: { modality: 'EMBEDDING' }, code: 'not_implemented' },
    { name: '没有钱包', snap: { wallet: null }, code: 'insufficient_balance' },
    { name: '可用余额为 0', snap: { wallet: { currency: 'USD', availableMicros: 0, fxRateId: null } }, code: 'insufficient_balance' },
    {
      name: '没有租户上限行',
      snap: { spend: { tenantCapMicros: null, tenantSpentMicros: 0, taskCapMicros: null, taskSpentMicros: 0 } },
      code: 'budget_exceeded',
    },
    {
      name: '当日用量达到租户上限',
      snap: { spend: { tenantCapMicros: 2100, tenantSpentMicros: 2100, taskCapMicros: null, taskSpentMicros: 0 } },
      code: 'budget_exceeded',
    },
    {
      name: '当日用量达到任务上限',
      snap: { spend: { tenantCapMicros: 10_000_000, tenantSpentMicros: 0, taskCapMicros: 3000, taskSpentMicros: 3000 } },
      code: 'budget_exceeded',
    },
    { name: '没有 ACTIVE 提示词', snap: { promptVersion: null }, code: 'precondition_failed' },
    { name: '没有生效价目表', snap: { priceList: null }, code: 'not_found' },
    { name: '没有选型', snap: { choice: null }, code: 'not_found' },
    {
      name: '海外一侧没有 ACTIVE 的虚拟密钥',
      snap: { gatewayKeys: [{ scope: 'CN', externalKeyId: 'vk-cn-1', allowedEndpointKeys: ['ep-cn'], status: 'ACTIVE' }] },
      code: 'forbidden',
    },
    {
      name: '主端点不在白名单',
      snap: { gatewayKeys: [{ scope: 'OVERSEAS', externalKeyId: 'vk-os-1', allowedEndpointKeys: ['ep-open-b'], status: 'ACTIVE' }] },
      code: 'forbidden',
    },
  ]
  for (const c of cases) {
    it(`${c.name} → ${c.code}`, async () => {
      const m = await mod()
      const store = fakeStore(snapshot(c.snap ?? {}))
      const tr = fakeTransport()
      await expectCode(m.createStoreBackedGateway({ store, transport: tr }).invoke(request(c.req ?? {})), c.code)
      expect(tr.calls).toHaveLength(0)
      expect(store.records).toHaveLength(0)
    })
  }

  it('边界：幂等键 200 个字符可以；ONBOARDING 租户可以；VISION 可以；美元钱包没有汇率可以；非美元有汇率可以', async () => {
    const m = await mod()
    const ok: { snap?: Partial<Snapshot>; req?: Partial<ModelRequest> }[] = [
      { req: { idempotencyKey: 'k'.repeat(200) } },
      { snap: { tenantStatus: 'ONBOARDING' } },
      { req: { modality: 'VISION' } },
      { snap: { wallet: { currency: 'USD', availableMicros: 1, fxRateId: null } } },
      { snap: { wallet: { currency: 'MYR', availableMicros: 50_000_000, fxRateId: 'fx-1' } } },
    ]
    for (const c of ok) {
      const store = fakeStore(snapshot(c.snap ?? {}))
      const tr = fakeTransport()
      await m.createStoreBackedGateway({ store, transport: tr }).invoke(request(c.req ?? {}))
      expect(tr.calls).toHaveLength(1)
      expect(store.records).toHaveLength(1)
    }
  })

  const order: { name: string; snap?: Partial<Snapshot>; req?: Partial<ModelRequest>; code: string }[] = [
    { name: '键非法 + 租户停用 → invalid_input', snap: { tenantStatus: 'SUSPENDED' }, req: { idempotencyKey: '' }, code: 'invalid_input' },
    { name: '租户停用 + 重复键 → forbidden', snap: { tenantStatus: 'SUSPENDED', duplicateCall: true }, code: 'forbidden' },
    {
      name: '重复键 + 缺汇率 → idempotency_conflict',
      snap: { duplicateCall: true, wallet: { currency: 'MYR', availableMicros: 1, fxRateId: null } },
      code: 'idempotency_conflict',
    },
    {
      name: '缺汇率 + IMAGE → precondition_failed',
      snap: { wallet: { currency: 'MYR', availableMicros: 1, fxRateId: null } },
      req: { modality: 'IMAGE' },
      code: 'precondition_failed',
    },
    {
      name: 'IMAGE + 没有上限行 → not_implemented',
      snap: { spend: { tenantCapMicros: null, tenantSpentMicros: 0, taskCapMicros: null, taskSpentMicros: 0 } },
      req: { modality: 'IMAGE' },
      code: 'not_implemented',
    },
  ]
  for (const c of order) {
    it(`顺序：${c.name}`, async () => {
      const m = await mod()
      const tr = fakeTransport()
      await expectCode(m.createStoreBackedGateway({ store: fakeStore(snapshot(c.snap ?? {})), transport: tr }).invoke(request(c.req ?? {})), c.code)
      expect(tr.calls).toHaveLength(0)
    })
  }
})

describe('GW-P4 记账内容', () => {
  it('结构化输出三次都不合格：记一条 FAILED（validation_failed），三次用量合计照实计费', async () => {
    const m = await mod()
    const store = fakeStore(snapshot())
    const tr = fakeTransport(() => ({ rawText: '{"nope":1}', parsedJson: { nope: 1 }, usage: { inputTokens: 100, outputTokens: 50, cachedTokens: 0 } }))
    await expectCode(m.createStoreBackedGateway({ store, transport: tr }).invoke(request()), 'validation_failed')
    expect(tr.calls).toHaveLength(3)
    expect(store.records).toHaveLength(1)
    const rec = store.records[0]!.record
    expect(rec.status).toBe('FAILED')
    expect(rec.errorCode).toBe('validation_failed')
    expect(rec.usage).toEqual({ inputTokens: 300, outputTokens: 150, cachedTokens: 0 })
    expect(rec.rawCostMicrosUsd).toBe(600)
    expect(rec.chargedMicrosUsd).toBe(applyMarkup(600, 2500))
  })

  it('主端点抛错切备用成功：记录的端点是备用端点，价格按备用端点', async () => {
    const m = await mod()
    const store = fakeStore(snapshot({ choice: { source: 'TENANT', primaryEndpointKey: 'ep-open', fallbackEndpointKey: 'ep-open-b' } }))
    const tr = fakeTransport((req) => {
      if (req.endpoint.key === 'ep-open') throw new Error('primary down')
      return { rawText: JSON.stringify(OUT), parsedJson: OUT, usage: USAGE }
    })
    const r = await m.createStoreBackedGateway({ store, transport: tr }).invoke(request())
    expect(r.usedFallback).toBe(true)
    expect(r.endpointKey).toBe('ep-open-b')
    const rec = store.records[0]!.record
    expect(rec.usedFallback).toBe(true)
    expect(rec.endpointKey).toBe('ep-open-b')
    expect(rec.rawCostMicrosUsd).toBe(5600)
    expect(r.costMicrosUsd).toBe(applyMarkup(5600, 2500))
  })
})
