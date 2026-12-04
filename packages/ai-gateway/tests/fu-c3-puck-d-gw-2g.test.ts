// FU-C3-PUCK-D-GW-2G 第一批验收（规格 docs/engineering/FU-C3-PUCK-D-GW-2G-SPEC.md §2、§3 第 5、6 条）：
// 价目单位不是 TOKEN（IMAGE、VIDEO_SECOND）的端点，在明确给出 modality 且为 TEXT 或 VISION 的请求里
// 不进入运行时上下文、不参与路由；modality 缺失时保持现有行为（锁定的 GW-P1）；TOKEN 端点不变。
// 由非实现方编写并锁定，实现者不得修改。
//
// 只用内存里的假存储与假传输，不连库、不是真实模型集成。被测模块用动态 import，让用例各自失败。
//
// 假设（规格没写死的地方）：
// - buildRuntimeContext 的 request 参数在本批多带一个可选的 modality 字段（运行时按对象读取）。
// - 明确给出 IMAGE / VIDEO 时，按次计价端点照旧进入上下文（规格只排除 TEXT、VISION 两种）。
// - 按次计价端点是主端点时，主端点不在上下文里，路由按“端点不存在”拒绝：AppError('not_found')；
//   不会改用备用端点（gateway.ts 本批不改，路由只在发起者地区不受支持时才改用备用）。
// - 前置/路由拒绝时传输 0 调用、recordCall 0 次。

import { AppError, applyMarkup, type ModelGateway, type ModelRequest, tokenCostMicros } from '@platform/core'
import { describe, expect, it } from 'vitest'
import type { GatewayRuntimeContext, LlmTransport, ModelCallRecord, TransportCompletionRequest, TransportCompletionResult } from '../src/types.ts'

// ---------------------------------------------------------------- 被测模块（动态加载）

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

type Snapshot = {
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

interface Store {
  loadSnapshot(input: { taskKey: string; taskCategory: string | null; idempotencyKey: string }): Promise<Snapshot>
  recordCall(input: { record: ModelCallRecord; snapshot: Snapshot }): Promise<{ modelCallId: string; charged: boolean }>
}

type CtxRequest = { taskKey: string; dataLevel: ModelRequest['dataLevel']; modality?: ModelRequest['modality'] }

interface AssemblyModule {
  buildRuntimeContext(
    snapshot: Snapshot,
    request: CtxRequest,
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

const TENANT_A = '11111111-1111-4111-8111-11111111aaaa'
const TENANT_B = '11111111-1111-4111-8111-11111111bbbb'

const OUT = { ops: [], summary: 'ok' }
const SCHEMA = {
  type: 'object',
  required: ['ops', 'summary'],
  additionalProperties: false,
  properties: { ops: { type: 'array' }, summary: { type: 'string' } },
}

function tokenEndpoint(key: string, over: Partial<EndpointRow> = {}): EndpointRow {
  return {
    id: `id-${key}`,
    key,
    provider: 'gwtopen',
    model: `model-${key}`,
    restrictionClass: 'OPEN',
    dataRegion: 'SG',
    modalities: ['TEXT', 'VISION'],
    contextWindowTokens: 128_000,
    enabled: true,
    trainsOnData: false,
    retentionDays: 0,
    zeroRetentionEnabled: true,
    price: {
      priceItemId: `pi-${key}`,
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

/** 按张 / 按秒计价、同时声明支持 TEXT、VISION、评估通过的端点（规格 §2 的“免费文本”漏洞形态） */
function perUnitEndpoint(key: string, unit: 'IMAGE' | 'VIDEO_SECOND', over: Partial<EndpointRow> = {}): EndpointRow {
  return tokenEndpoint(key, {
    provider: 'gwtopenb',
    price: {
      priceItemId: `pi-${key}`,
      unit,
      inputCostPerMtokMicros: null,
      outputCostPerMtokMicros: null,
      cachedCostPerMtokMicros: null,
      unitCostMicros: unit === 'IMAGE' ? 40_000 : 70_000,
    },
    ...over,
  })
}

const ALL_KEYS = ['ep-tok', 'ep-tok2', 'ep-img', 'ep-vid']

function snapshot(over: Partial<Snapshot> = {}): Snapshot {
  return {
    tenantId: TENANT_A,
    todayUtc: '2026-12-04',
    loadedAt: '2026-12-04 08:00:00.123456+00',
    tenantStatus: 'ACTIVE',
    taskCategory: 'SITE_EDIT_ASSISTANT',
    priceList: { id: 'pl-1', markupBps: 2500 },
    endpoints: [tokenEndpoint('ep-tok'), perUnitEndpoint('ep-img', 'IMAGE'), perUnitEndpoint('ep-vid', 'VIDEO_SECOND')],
    providerPolicies: [],
    eligibilities: [],
    cnConsent: null,
    choice: { source: 'TENANT', primaryEndpointKey: 'ep-tok', fallbackEndpointKey: null },
    gatewayKeys: [{ scope: 'OVERSEAS', externalKeyId: 'vk-os-1', allowedEndpointKeys: ALL_KEYS, status: 'ACTIVE' }],
    spend: { tenantCapMicros: 10_000_000, tenantSpentMicros: 0, taskCapMicros: null, taskSpentMicros: 0 },
    promptVersion: { promptKey: 'site.patch', version: 3 },
    wallet: { currency: 'USD', availableMicros: 50_000_000, fxRateId: null },
    duplicateCall: false,
    ...over,
  }
}

interface FakeStore extends Store {
  loads: number
  records: { record: ModelCallRecord; snapshot: Snapshot }[]
}

function fakeStore(snap: Snapshot): FakeStore {
  const s: FakeStore = {
    loads: 0,
    records: [],
    async loadSnapshot() {
      s.loads += 1
      return structuredClone(snap)
    },
    async recordCall(input) {
      s.records.push({ record: structuredClone(input.record), snapshot: input.snapshot })
      return { modelCallId: `mc-${s.records.length}`, charged: input.record.chargedMicrosUsd > 0 }
    },
  }
  return s
}

type Usage = TransportCompletionResult['usage']
const USAGE: Usage = { inputTokens: 1000, outputTokens: 500, cachedTokens: 200 }
/** ep-tok 上 USAGE 的原价 2100，加价 25% 后 2625 */
const TOK_RAW = 2100
const TOK_CHARGED = 2625

function fakeTransport(
  respond: (req: TransportCompletionRequest, n: number) => TransportCompletionResult | Promise<TransportCompletionResult> = () => ({
    rawText: JSON.stringify(OUT),
    parsedJson: OUT,
    usage: { ...USAGE },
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

let seq = 0
function request(over: Partial<ModelRequest> = {}): ModelRequest {
  seq += 1
  return {
    taskKey: 'site.patch',
    dataLevel: 'INTERNAL',
    modality: 'TEXT',
    variables: { instruction: 'x', page: '{}' },
    outputSchema: SCHEMA,
    initiator: { kind: 'MEMBER', country: null },
    idempotencyKey: `wf:2g-${seq}:propose`,
    maxOutputTokens: 4000,
    ...over,
  }
}

async function expectCode(p: Promise<unknown>, code: string): Promise<AppError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  )
  expect(err, `应当抛出 AppError(${code})，而不是成功返回`).toBeInstanceOf(AppError)
  expect((err as AppError).code).toBe(code)
  return err as AppError
}

const noopParts = () => ({
  transport: fakeTransport(),
  walletGate: { available: async () => null },
  onCallRecorded: async () => undefined,
})

const ctxKeys = (ctx: GatewayRuntimeContext) => [...ctx.endpoints.keys()].sort()

// ---------------------------------------------------------------- 0. 自检

describe('GW2G-0 夹具自检', () => {
  it('ep-tok 上 USAGE 原价 2100、加价 25% 后 2625', () => {
    expect(tokenCostMicros(1000, 1_000_000) + tokenCostMicros(500, 2_000_000) + tokenCostMicros(200, 500_000)).toBe(TOK_RAW)
    expect(applyMarkup(TOK_RAW, 2500)).toBe(TOK_CHARGED)
  })
})

// ---------------------------------------------------------------- 1. buildRuntimeContext

describe('GW2G-1 buildRuntimeContext：按次计价端点随请求模态进出上下文（§2）', () => {
  for (const modality of ['TEXT', 'VISION'] as const) {
    it(`modality = ${modality}：IMAGE、VIDEO_SECOND 计价的端点不进入 endpoints，TOKEN 端点保留`, async () => {
      const m = await mod()
      const ctx = m.buildRuntimeContext(snapshot(), { taskKey: 'site.patch', dataLevel: 'INTERNAL', modality }, noopParts())
      expect(ctxKeys(ctx)).toEqual(['ep-tok'])
      expect(ctx.endpoints.has('ep-img')).toBe(false)
      expect(ctx.endpoints.has('ep-vid')).toBe(false)
    })
  }

  it('modality 缺失：保持现有行为，按次计价端点保留并带 unitPriceMicrosUsd、token 价为 0（与锁定的 GW-P1 一致）', async () => {
    const m = await mod()
    const ctx = m.buildRuntimeContext(snapshot(), { taskKey: 'site.patch', dataLevel: 'INTERNAL' }, noopParts())
    expect(ctxKeys(ctx)).toEqual(['ep-img', 'ep-tok', 'ep-vid'])
    expect(ctx.endpoints.get('ep-img')?.unitPriceMicrosUsd).toBe(40_000)
    expect(ctx.endpoints.get('ep-vid')?.unitPriceMicrosUsd).toBe(70_000)
    expect(ctx.endpoints.get('ep-img')?.inputPricePerMillionMicros).toBe(0)
  })

  for (const modality of ['IMAGE', 'VIDEO'] as const) {
    it(`modality = ${modality}（明确给出、但不是 TEXT/VISION）：按次计价端点照旧保留`, async () => {
      const m = await mod()
      const ctx = m.buildRuntimeContext(snapshot(), { taskKey: 'site.patch', dataLevel: 'INTERNAL', modality }, noopParts())
      expect(ctxKeys(ctx)).toEqual(['ep-img', 'ep-tok', 'ep-vid'])
      expect(ctx.endpoints.get('ep-img')?.unitPriceMicrosUsd).toBe(40_000)
    })
  }

  it('TOKEN 端点在 TEXT 请求里的映射与不带 modality 时逐字段相同', async () => {
    const m = await mod()
    const snap = snapshot({ endpoints: [tokenEndpoint('ep-tok'), tokenEndpoint('ep-tok2', { modalities: ['TEXT'], contextWindowTokens: null })] })
    const withText = m.buildRuntimeContext(snap, { taskKey: 'site.patch', dataLevel: 'INTERNAL', modality: 'TEXT' }, noopParts())
    const without = m.buildRuntimeContext(snap, { taskKey: 'site.patch', dataLevel: 'INTERNAL' }, noopParts())
    expect(ctxKeys(withText)).toEqual(['ep-tok', 'ep-tok2'])
    for (const k of ['ep-tok', 'ep-tok2']) {
      expect(withText.endpoints.get(k)).toEqual(without.endpoints.get(k))
      expect(withText.endpoints.get(k)?.unitPriceMicrosUsd).toBeUndefined()
    }
    expect(withText.endpoints.get('ep-tok')?.inputPricePerMillionMicros).toBe(1_000_000)
  })

  it('排除只看价目单位：TOKEN 计价、只声明 IMAGE 模态的端点在 TEXT 请求里仍进入上下文（由路由按模态拒绝）', async () => {
    const m = await mod()
    const snap = snapshot({ endpoints: [tokenEndpoint('ep-tok', { modalities: ['IMAGE'] })] })
    const ctx = m.buildRuntimeContext(snap, { taskKey: 'site.patch', dataLevel: 'INTERNAL', modality: 'TEXT' }, noopParts())
    expect(ctxKeys(ctx)).toEqual(['ep-tok'])
  })

  it('按次计价、只声明 TEXT 模态的端点在 TEXT 请求里也被排除', async () => {
    const m = await mod()
    const snap = snapshot({ endpoints: [perUnitEndpoint('ep-img', 'IMAGE', { modalities: ['TEXT'] }), tokenEndpoint('ep-tok')] })
    const ctx = m.buildRuntimeContext(snap, { taskKey: 'site.patch', dataLevel: 'INTERNAL', modality: 'TEXT' }, noopParts())
    expect(ctxKeys(ctx)).toEqual(['ep-tok'])
  })

  it('不跨请求缓存：同一份快照先按 TEXT、再不带 modality 装配，第二次仍有按次计价端点；快照本身不被改', async () => {
    const m = await mod()
    const snap = snapshot()
    const before = structuredClone(snap)
    expect(ctxKeys(m.buildRuntimeContext(snap, { taskKey: 'site.patch', dataLevel: 'INTERNAL', modality: 'TEXT' }, noopParts()))).toEqual(['ep-tok'])
    expect(ctxKeys(m.buildRuntimeContext(snap, { taskKey: 'site.patch', dataLevel: 'INTERNAL' }, noopParts()))).toEqual(['ep-img', 'ep-tok', 'ep-vid'])
    expect(snap).toEqual(before)
  })
})

// ---------------------------------------------------------------- 2. createStoreBackedGateway

describe('GW2G-2 createStoreBackedGateway：文本请求不走按次计价端点（§3 第 5 条）', () => {
  const cases = [
    { name: 'IMAGE 计价 · TEXT · 结构化', ep: 'ep-img', req: {} },
    { name: 'VIDEO_SECOND 计价 · TEXT · 结构化', ep: 'ep-vid', req: {} },
    { name: 'IMAGE 计价 · VISION · 结构化', ep: 'ep-img', req: { modality: 'VISION' as const } },
    { name: 'IMAGE 计价 · TEXT · 非结构化', ep: 'ep-img', req: { outputSchema: undefined } },
  ]
  for (const c of cases) {
    it(`按次计价端点是唯一候选（${c.name}）：路由拒绝 not_found，不是免费成功；传输 0 调用、recordCall 0 次`, async () => {
      const m = await mod()
      const snap = snapshot({
        endpoints: [perUnitEndpoint('ep-img', 'IMAGE'), perUnitEndpoint('ep-vid', 'VIDEO_SECOND')],
        choice: { source: 'TENANT', primaryEndpointKey: c.ep, fallbackEndpointKey: null },
      })
      const store = fakeStore(snap)
      const ft = fakeTransport()
      await expectCode(m.createStoreBackedGateway({ store, transport: ft }).invoke(request(c.req)), 'not_found')
      expect(ft.calls).toHaveLength(0)
      expect(store.records).toHaveLength(0)
    })
  }

  it('重放：同一请求（同一幂等键）连续 3 次，每次都 not_found，传输与记账始终 0 次', async () => {
    const m = await mod()
    const snap = snapshot({
      endpoints: [perUnitEndpoint('ep-img', 'IMAGE')],
      choice: { source: 'TENANT', primaryEndpointKey: 'ep-img', fallbackEndpointKey: null },
    })
    const store = fakeStore(snap)
    const ft = fakeTransport()
    const gw = m.createStoreBackedGateway({ store, transport: ft })
    const req = request()
    for (let i = 0; i < 3; i += 1) {
      await expectCode(gw.invoke(req), 'not_found')
    }
    expect(ft.calls).toHaveLength(0)
    expect(store.records).toHaveLength(0)
  })

  it('按次计价端点是主端点、TOKEN 端点是备用：照样 not_found，传输 0 调用（不靠按次端点免费交付）', async () => {
    const m = await mod()
    const snap = snapshot({ choice: { source: 'TENANT', primaryEndpointKey: 'ep-img', fallbackEndpointKey: 'ep-tok' } })
    const store = fakeStore(snap)
    const ft = fakeTransport()
    await expectCode(m.createStoreBackedGateway({ store, transport: ft }).invoke(request()), 'not_found')
    expect(ft.calls).toHaveLength(0)
    expect(store.records).toHaveLength(0)
  })

  it('与 TOKEN 端点并存（TOKEN 主、按次备用）：只走 TOKEN 端点，按 token 正常计费 2625', async () => {
    const m = await mod()
    const snap = snapshot({ choice: { source: 'TENANT', primaryEndpointKey: 'ep-tok', fallbackEndpointKey: 'ep-img' } })
    const store = fakeStore(snap)
    const ft = fakeTransport()
    const res = await m.createStoreBackedGateway({ store, transport: ft }).invoke(request())
    expect(res.output).toEqual(OUT)
    expect(ft.calls.map((c) => c.endpoint.key)).toEqual(['ep-tok'])
    expect(store.records).toHaveLength(1)
    const rec = store.records[0]?.record
    expect(rec?.endpointKey).toBe('ep-tok')
    expect(rec?.usedFallback).toBe(false)
    expect(rec?.rawCostMicrosUsd).toBe(TOK_RAW)
    expect(rec?.chargedMicrosUsd).toBe(TOK_CHARGED)
  })

  it('按次计价端点作为备用、主端点传输失败：不切到按次端点，external_unavailable，传输只打到 TOKEN 端点，没有正数扣费', async () => {
    const m = await mod()
    const snap = snapshot({ choice: { source: 'TENANT', primaryEndpointKey: 'ep-tok', fallbackEndpointKey: 'ep-img' } })
    const store = fakeStore(snap)
    const ft = fakeTransport((req) => {
      if (req.endpoint.key === 'ep-tok') throw new Error('upstream down')
      return { rawText: JSON.stringify(OUT), parsedJson: OUT, usage: { ...USAGE } }
    })
    await expectCode(m.createStoreBackedGateway({ store, transport: ft }).invoke(request()), 'external_unavailable')
    expect(ft.calls.length).toBeGreaterThanOrEqual(1)
    expect(ft.calls.every((c) => c.endpoint.key === 'ep-tok')).toBe(true)
    for (const r of store.records) {
      expect(r.record.endpointKey).not.toBe('ep-img')
      expect(r.record.status).toBe('FAILED')
      expect(r.record.chargedMicrosUsd).toBe(0)
    }
  })

  it('VISION 请求同理：TOKEN 主、按秒计价备用，主端点失败不切备用', async () => {
    const m = await mod()
    const snap = snapshot({ choice: { source: 'TENANT', primaryEndpointKey: 'ep-tok', fallbackEndpointKey: 'ep-vid' } })
    const store = fakeStore(snap)
    const ft = fakeTransport((req) => {
      if (req.endpoint.key === 'ep-tok') throw new Error('upstream down')
      return { rawText: JSON.stringify(OUT), parsedJson: OUT, usage: { ...USAGE } }
    })
    await expectCode(m.createStoreBackedGateway({ store, transport: ft }).invoke(request({ modality: 'VISION' })), 'external_unavailable')
    expect(ft.calls.every((c) => c.endpoint.key === 'ep-tok')).toBe(true)
  })

  it('对照：两个 TOKEN 端点主备时，主端点失败照常切到 TOKEN 备用并按备用价计费（说明上一条不是备用机制本身坏了）', async () => {
    const m = await mod()
    const snap = snapshot({
      endpoints: [tokenEndpoint('ep-tok'), tokenEndpoint('ep-tok2'), perUnitEndpoint('ep-img', 'IMAGE')],
      choice: { source: 'TENANT', primaryEndpointKey: 'ep-tok', fallbackEndpointKey: 'ep-tok2' },
    })
    const store = fakeStore(snap)
    const ft = fakeTransport((req) => {
      if (req.endpoint.key === 'ep-tok') throw new Error('upstream down')
      return { rawText: JSON.stringify(OUT), parsedJson: OUT, usage: { ...USAGE } }
    })
    const res = await m.createStoreBackedGateway({ store, transport: ft }).invoke(request())
    expect(res.output).toEqual(OUT)
    expect(ft.calls.map((c) => c.endpoint.key)).toEqual(['ep-tok', 'ep-tok2'])
    const ok = store.records.find((r) => r.record.status === 'SUCCEEDED')
    expect(ok?.record.endpointKey).toBe('ep-tok2')
    expect(ok?.record.chargedMicrosUsd).toBe(TOK_CHARGED)
  })
})

// ---------------------------------------------------------------- 3. 跨租户

describe('GW2G-3 跨租户：各自快照各自判定（§3 第 6 条）', () => {
  it('A 只有按次计价端点被拒、B 有 TOKEN 端点照常计费；交替调用互不影响，记账只落在 B、租户号是 B', async () => {
    const m = await mod()
    const storeA = fakeStore(
      snapshot({
        tenantId: TENANT_A,
        endpoints: [perUnitEndpoint('ep-img', 'IMAGE')],
        choice: { source: 'TENANT', primaryEndpointKey: 'ep-img', fallbackEndpointKey: null },
      }),
    )
    const storeB = fakeStore(snapshot({ tenantId: TENANT_B, choice: { source: 'TENANT', primaryEndpointKey: 'ep-tok', fallbackEndpointKey: 'ep-img' } }))
    const ftA = fakeTransport()
    const ftB = fakeTransport()
    const gwA = m.createStoreBackedGateway({ store: storeA, transport: ftA })
    const gwB = m.createStoreBackedGateway({ store: storeB, transport: ftB })

    await expectCode(gwA.invoke(request()), 'not_found')
    await gwB.invoke(request())
    await expectCode(gwA.invoke(request()), 'not_found')
    await gwB.invoke(request())

    expect(ftA.calls).toHaveLength(0)
    expect(storeA.records).toHaveLength(0)
    expect(ftB.calls.map((c) => c.endpoint.key)).toEqual(['ep-tok', 'ep-tok'])
    expect(storeB.records).toHaveLength(2)
    for (const r of storeB.records) {
      expect(r.record.tenantId).toBe(TENANT_B)
      expect(r.record.endpointKey).toBe('ep-tok')
      expect(r.record.chargedMicrosUsd).toBe(TOK_CHARGED)
    }
  })

  it('同一网关实例、存储按调用返回不同租户的快照：前一次的 TEXT 排除不影响后一次', async () => {
    const m = await mod()
    const snaps = [
      snapshot({
        tenantId: TENANT_A,
        endpoints: [perUnitEndpoint('ep-img', 'IMAGE')],
        choice: { source: 'TENANT', primaryEndpointKey: 'ep-img', fallbackEndpointKey: null },
      }),
      snapshot({ tenantId: TENANT_B }),
    ]
    let i = 0
    const records: ModelCallRecord[] = []
    const store: Store = {
      async loadSnapshot() {
        return structuredClone(snaps[i++ % 2] as Snapshot)
      },
      async recordCall(input) {
        records.push(structuredClone(input.record))
        return { modelCallId: `mc-${records.length}`, charged: true }
      },
    }
    const ft = fakeTransport()
    const gw = m.createStoreBackedGateway({ store, transport: ft })
    await expectCode(gw.invoke(request()), 'not_found')
    await gw.invoke(request())
    expect(ft.calls.map((c) => c.endpoint.key)).toEqual(['ep-tok'])
    expect(records.map((r) => r.tenantId)).toEqual([TENANT_B])
  })
})
