// FU-C3-PUCK-D-GW 安全审查回归（审查发现 C1、C3）。由非实现方编写并锁定，实现者不得修改。
//
// C1(b)：redactPiiPayload 对 JSON.stringify 后的多行文字（号码、姓名前面是转义序列 \n、\t、\r）也要脱敏；
//        号码前面是普通字母或数字时，行为与修改前一致（下方“基线”取自修改前 pii.ts 的实际输出）。
// C3：createStoreBackedGateway 收到合法输出但 inputTokens、outputTokens 都为 0 且没有正的 units 时，
//     不交付结果、不以 SUCCEEDED 记账；usage 正常时照常成功。
//
// 只用内存假存储与假传输，不连库、不是真实模型集成。
//
// 假设（规格没写死的地方）：
// - 零用量最终以 AppError('external_unavailable') 失败（不论中间是否经网关的重试或备用端点）。
// - 零用量失败时 recordCall 可以记 FAILED，也可以不记，但不得出现 status=SUCCEEDED 的记录。
// - 主端点零用量、备用端点用量正常时，允许经备用成功；成功时记账的扣费必须为正。

import { AppError, applyMarkup, type ModelGateway, type ModelRequest } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { redactPiiPayload, restorePiiPayload } from '../src/index.ts'
import type { LlmTransport, ModelCallRecord, TransportCompletionRequest, TransportCompletionResult } from '../src/types.ts'

// ================================================================ C1(b) 序列化文本里的多行个人信息

const MULTILINE: { name: string; text: string; secret: string; kind: string }[] = [
  { name: '中文 + \\n + 国内手机号', text: '联系我们\n13800138000', secret: '13800138000', kind: 'PHONE' },
  { name: 'Call + \\n + 国际号码', text: 'Call\n+1 415 555 0100', secret: '415 555 0100', kind: 'PHONE' },
  { name: 'tel: + \\n + 区号座机', text: 'tel:\n0755-12345678', secret: '0755-12345678', kind: 'PHONE' },
  { name: '姓名： + \\n + 中文姓名', text: '姓名：\n张三', secret: '张三', kind: 'PERSON' },
  { name: 'WeChat: + \\n + 微信号', text: 'WeChat:\nabc_123', secret: 'abc_123', kind: 'WECHAT' },
  { name: 'Phone: + \\t + 国际号码', text: 'Phone:\t+1 415 555 0100', secret: '415 555 0100', kind: 'PHONE' },
  { name: '中文 + \\r + 国内手机号', text: '手机\r13800138000', secret: '13800138000', kind: 'PHONE' },
  { name: '中文 + \\r\\n + 国内手机号', text: '热线\r\n13912345678', secret: '13912345678', kind: 'PHONE' },
]

describe('C1b redactPiiPayload：JSON 序列化后的多行文字', () => {
  for (const c of MULTILINE) {
    it(`${c.name}：序列化文本中原值被占位符替换，且能还原`, () => {
      const page = JSON.stringify({ content: [{ type: 'Hero', props: { id: 'h1', headline: c.text } }] })
      expect(page, '自检：序列化后是转义序列，不是真换行').not.toMatch(/[\n\t\r]/)
      const payload = { instruction: 'make it shorter', page }
      const { sanitized, map } = redactPiiPayload(payload)
      expect(sanitized.page).not.toContain(c.secret)
      expect(sanitized.page).toMatch(new RegExp(`\\[\\[PII_${c.kind}_\\d+\\]\\]`))
      expect(map.count).toBeGreaterThan(0)
      expect(sanitized.instruction).toBe('make it shorter')
      // 脱敏后的仍是合法 JSON（转义序列没有被吃掉），还原后与原文完全一致
      expect(() => JSON.parse(sanitized.page)).not.toThrow()
      expect(restorePiiPayload(sanitized, map)).toEqual(payload)
    })
  }

  for (const c of MULTILINE) {
    it(`${c.name}：未序列化的原始字符串同样脱敏`, () => {
      const { sanitized } = redactPiiPayload({ headline: c.text })
      expect(sanitized.headline).not.toContain(c.secret)
    })
  }

  it('一段序列化文本里有多处多行个人信息：全部替换', () => {
    const page = JSON.stringify({ a: '联系我们\n13800138000', b: 'Call\n+1 415 555 0100', c: '姓名：\n张三' })
    const { sanitized, map } = redactPiiPayload({ page })
    for (const s of ['13800138000', '415 555 0100', '张三']) expect(sanitized.page).not.toContain(s)
    expect(map.count).toBe(3)
  })
})

// 基线：修改前 pii.ts 对同一序列化文本的实际输出（号码前面是普通字母或数字，或不是 \n\t\r 的转义）
const BASELINE: { text: string; expected: string }[] = [
  { text: 'abc13800138000', expected: '{"t":"abc13800138000"}' },
  { text: 'abcn13800138000', expected: '{"t":"abcn13800138000"}' },
  { text: 'SKU13800138000', expected: '{"t":"SKU13800138000"}' },
  { text: 'model0755-12345678', expected: '{"t":"model0755-12345678"}' },
  { text: 'tel:x0755-12345678', expected: '{"t":"tel:x0755-12345678"}' },
  { text: 'x+14155550100', expected: '{"t":"x+[[PII_PHONE_1]]"}' },
  { text: 'v2+14155550100', expected: '{"t":"v2+[[PII_PHONE_1]]"}' },
  { text: 'Model VALVE-304, 220V 50Hz, since 2001', expected: '{"t":"Model VALVE-304, 220V 50Hz, since 2001"}' },
]

describe('C1b redactPiiPayload：号码前是普通字母或数字时与修改前一致（不误判）', () => {
  for (const b of BASELINE) {
    it(`${JSON.stringify(b.text)} → ${b.expected}`, () => {
      const page = JSON.stringify({ t: b.text })
      expect(redactPiiPayload({ page }).sanitized.page).toBe(b.expected)
    })
  }

  it('字母后紧跟号码（无转义）：map 为空', () => {
    const { map } = redactPiiPayload({ page: JSON.stringify({ t: 'abc13800138000 abcn13800138000 SKU13800138000' }) })
    expect(map.count).toBe(0)
  })
})

// ================================================================ C3 零用量不交付

type Snapshot = Record<string, unknown>
interface Store {
  loadSnapshot(input: { taskKey: string; taskCategory: string | null; idempotencyKey: string }): Promise<Snapshot>
  recordCall(input: { record: ModelCallRecord; snapshot: Snapshot }): Promise<{ modelCallId: string; charged: boolean }>
}
interface AssemblyModule {
  createStoreBackedGateway(deps: { store: Store; transport: LlmTransport }): ModelGateway
}

async function mod(): Promise<AssemblyModule> {
  const m = (await import('../src/runtime-assembly.ts')) as unknown as Partial<AssemblyModule>
  if (typeof m.createStoreBackedGateway !== 'function') throw new Error('runtime-assembly.ts 没有导出 createStoreBackedGateway')
  return m as AssemblyModule
}

const TENANT = '11111111-1111-4111-8111-111111111111'
const OUT = { ops: [], summary: 'ok' }
const SCHEMA = {
  type: 'object',
  required: ['ops', 'summary'],
  additionalProperties: false,
  properties: { ops: { type: 'array' }, summary: { type: 'string' } },
}

function endpoint(key: string, provider: string, dataRegion: string) {
  return {
    id: `id-${key}`,
    key,
    provider,
    model: `model-${key}`,
    restrictionClass: 'OPEN',
    dataRegion,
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
  }
}

function snapshot(over: Snapshot = {}): Snapshot {
  return {
    tenantId: TENANT,
    todayUtc: '2026-12-04',
    loadedAt: '2026-12-04 08:00:00.123456+00',
    tenantStatus: 'ACTIVE',
    taskCategory: 'SITE_EDIT_ASSISTANT',
    priceList: { id: 'pl-1', markupBps: 2500 },
    endpoints: [endpoint('ep-open', 'gwtopen', 'SG'), endpoint('ep-open-b', 'gwtopenb', 'US')],
    providerPolicies: [],
    eligibilities: [],
    cnConsent: null,
    choice: { source: 'PRESET_STANDARD', primaryEndpointKey: 'ep-open', fallbackEndpointKey: null },
    gatewayKeys: [{ scope: 'OVERSEAS', externalKeyId: 'vk-os-1', allowedEndpointKeys: ['ep-open', 'ep-open-b'], status: 'ACTIVE' }],
    spend: { tenantCapMicros: 10_000_000, tenantSpentMicros: 0, taskCapMicros: null, taskSpentMicros: 0 },
    promptVersion: { promptKey: 'site.patch', version: 3 },
    wallet: { currency: 'USD', availableMicros: 50_000_000, fxRateId: null },
    duplicateCall: false,
    ...over,
  }
}

interface FakeStore extends Store {
  records: { record: ModelCallRecord; snapshot: Snapshot }[]
}

function fakeStore(snap: Snapshot): FakeStore {
  const records: FakeStore['records'] = []
  return {
    records,
    async loadSnapshot() {
      return structuredClone(snap)
    },
    async recordCall(input) {
      records.push({ record: structuredClone(input.record), snapshot: input.snapshot })
      return { modelCallId: `mc-${records.length}`, charged: input.record.chargedMicrosUsd > 0 }
    },
  }
}

type Usage = TransportCompletionResult['usage']
const USAGE: Usage = { inputTokens: 1000, outputTokens: 500, cachedTokens: 200 }

function fakeTransport(
  respond: (req: TransportCompletionRequest, n: number) => TransportCompletionResult,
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

const ok = (usage: unknown) => (): TransportCompletionResult => ({ rawText: JSON.stringify(OUT), parsedJson: OUT, usage: usage as Usage })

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
  expect(err, `应当抛出 AppError(${code})，不应交付结果`).toBeInstanceOf(AppError)
  expect((err as AppError).code).toBe(code)
  return err as AppError
}

function expectNoSucceededRecord(store: FakeStore): void {
  for (const r of store.records) {
    expect(r.record.status, '零用量不得以 SUCCEEDED 记账').not.toBe('SUCCEEDED')
  }
}

const ZERO_USAGES: { name: string; usage: unknown }[] = [
  { name: '三项全 0', usage: { inputTokens: 0, outputTokens: 0, cachedTokens: 0 } },
  { name: '输入输出为 0、只有缓存 token', usage: { inputTokens: 0, outputTokens: 0, cachedTokens: 500 } },
  { name: '输入输出为 0、units=0', usage: { inputTokens: 0, outputTokens: 0, cachedTokens: 0, units: 0 } },
  { name: '输入输出为 0、units 为负', usage: { inputTokens: 0, outputTokens: 0, cachedTokens: 0, units: -3 } },
  { name: '没有 usage', usage: undefined },
]

describe('C3 createStoreBackedGateway：零用量不交付', () => {
  for (const z of ZERO_USAGES) {
    it(`${z.name}：invoke 抛 external_unavailable，不出现 SUCCEEDED 记录`, async () => {
      const m = await mod()
      const store = fakeStore(snapshot())
      const tr = fakeTransport(ok(z.usage))
      await expectCode(m.createStoreBackedGateway({ store, transport: tr }).invoke(request()), 'external_unavailable')
      expect(tr.calls.length).toBeGreaterThan(0)
      expectNoSucceededRecord(store)
    })
  }

  it('主备端点都返回零用量：最终失败（external_unavailable），不出现 SUCCEEDED 记录', async () => {
    const m = await mod()
    const store = fakeStore(snapshot({ choice: { source: 'TENANT', primaryEndpointKey: 'ep-open', fallbackEndpointKey: 'ep-open-b' } }))
    const tr = fakeTransport(ok({ inputTokens: 0, outputTokens: 0, cachedTokens: 0 }))
    await expectCode(m.createStoreBackedGateway({ store, transport: tr }).invoke(request()), 'external_unavailable')
    expectNoSucceededRecord(store)
  })

  it('同一网关重复调用多次、每次都零用量：每次都失败，始终没有 SUCCEEDED 记录', async () => {
    const m = await mod()
    const store = fakeStore(snapshot())
    const gw = m.createStoreBackedGateway({ store, transport: fakeTransport(ok({ inputTokens: 0, outputTokens: 0, cachedTokens: 0 })) })
    for (let i = 0; i < 3; i++) await expectCode(gw.invoke(request({ idempotencyKey: `k-zero-${i}` })), 'external_unavailable')
    expectNoSucceededRecord(store)
  })

  it('主端点零用量、备用端点用量正常：若成功则走备用且扣费为正；所有 SUCCEEDED 记录扣费为正', async () => {
    const m = await mod()
    const store = fakeStore(snapshot({ choice: { source: 'TENANT', primaryEndpointKey: 'ep-open', fallbackEndpointKey: 'ep-open-b' } }))
    const tr = fakeTransport((req) => (req.endpoint.key === 'ep-open' ? ok({ inputTokens: 0, outputTokens: 0, cachedTokens: 0 })() : ok(USAGE)()))
    const r = await m
      .createStoreBackedGateway({ store, transport: tr })
      .invoke(request())
      .catch((e: unknown) => e)
    if (r instanceof Error) {
      expect(r).toBeInstanceOf(AppError)
      expect((r as AppError).code).toBe('external_unavailable')
    } else {
      const res = r as Awaited<ReturnType<ModelGateway['invoke']>>
      expect(res.endpointKey).toBe('ep-open-b')
      expect(res.costMicrosUsd).toBeGreaterThan(0)
    }
    for (const rec of store.records) {
      if (rec.record.status === 'SUCCEEDED') expect(rec.record.chargedMicrosUsd).toBeGreaterThan(0)
    }
  })

  it('usage 正常：照常成功、按用量计费，记一条 SUCCEEDED', async () => {
    const m = await mod()
    const store = fakeStore(snapshot())
    const r = await m.createStoreBackedGateway({ store, transport: fakeTransport(ok(USAGE)) }).invoke(request())
    expect(r.output).toEqual(OUT)
    expect(r.costMicrosUsd).toBe(applyMarkup(2100, 2500))
    expect(store.records).toHaveLength(1)
    expect(store.records[0]?.record.status).toBe('SUCCEEDED')
    expect(store.records[0]?.record.chargedMicrosUsd).toBe(applyMarkup(2100, 2500))
  })

  for (const [name, usage] of [
    ['只有输入 token', { inputTokens: 1000, outputTokens: 0, cachedTokens: 0 }],
    ['只有输出 token', { inputTokens: 0, outputTokens: 500, cachedTokens: 0 }],
  ] as const) {
    it(`${name}：照常成功，扣费为正`, async () => {
      const m = await mod()
      const store = fakeStore(snapshot())
      const r = await m.createStoreBackedGateway({ store, transport: fakeTransport(ok(usage)) }).invoke(request())
      expect(r.output).toEqual(OUT)
      expect(r.costMicrosUsd).toBeGreaterThan(0)
      expect(store.records.filter((x) => x.record.status === 'SUCCEEDED')).toHaveLength(1)
    })
  }
})
