// FU-C3-PUCK-D-GW-2G 第二批验收（规格 docs/engineering/FU-C3-PUCK-D-GW-2G-SPEC.md “第二批”§4、§5：会话带发起者国家，透传到网关 initiator.country）。
// 由非实现方编写并锁定，实现者不得修改。
//
// 被测：apps/admin/src/editor/ai-gateway-proposer.ts 的 normalizeInitiatorCountry、createGatewayProposer、resolveAiProposer；
// apps/admin/src/server/ai-propose.ts 的 proposeAiEdit。网关一律是本文件里的记录型假 ModelGateway（记录 invoke 参数、返回固定输出），
// 不是真实模型集成。数据库只在 PGlite 上跑，未在真实 PostgreSQL 上验证。
// 被测导出一律按需动态取：新导出不存在时，相关用例逐条失败，不会整文件加载失败。
//
// 假设（规格没写死的地方）：
// - resolveAiProposer 的“第三个参数加可选 initiatorCountry”理解为第三个参数对象 { idempotencyKey, dataLevel } 上多一个可选字段 initiatorCountry。
// - “去首尾空白”按 String.prototype.trim 的空白定义；本文件不使用 trim 与“不可见字符”定义可能有分歧的输入（BOM、全角空格、ß、无点 ı 等）。
// - 网关收到的 initiator 恰好是 { kind, country } 两个键（toEqual 严格比较）。

import { randomUUID } from 'node:crypto'
import type { ModelGateway, ModelRequest, ModelResponse } from '@platform/core'
import type { Db } from '@platform/db'
import { MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { demoHomePage } from '../src/app/editor/demo-page.ts'
import { toPuckData } from '../src/editor/puck-data.ts'
import { createWorld, seedTenant, type World } from './fu-c3-puck-d-gw-fixtures.ts'

// ---------------------------------------------------------------- 被测模块（按需取导出）

type Normalize = (v: unknown) => string | null
interface Proposer {
  propose(args: { page: PageData; instruction: string; locale: 'zh-CN' | 'en' }): Promise<{ ops: unknown[]; summary: string }>
}
type CreateGatewayProposer = (gateway: ModelGateway, opts?: Record<string, unknown>) => Proposer
type ResolveAiProposer = (
  gateway: ModelGateway | null,
  uiLocale?: 'zh-CN' | 'en',
  model?: Record<string, unknown>,
) => { mode: 'model'; proposer: Proposer } | { mode: 'sandbox'; proposer: Proposer; notice: string }

async function proposerExport<T>(name: string): Promise<T> {
  const m = (await import('../src/editor/ai-gateway-proposer.ts')) as unknown as Record<string, unknown>
  const f = m[name]
  if (typeof f !== 'function') throw new Error(`ai-gateway-proposer.ts 没有导出 ${name}`)
  return f as T
}

type Ui = 'zh-CN' | 'en'
interface Deps {
  db: Db | null
  gateway: ModelGateway | null
  uiLocale: Ui
  allowSandbox: boolean
}
type ProposeResult =
  | { ok: true; sandbox: boolean; notice?: string; data: { content: { type: string; props: Record<string, unknown> }[] } }
  | { ok: false; issues: string[] }
type ProposeFn = (deps: Deps, session: Record<string, unknown>, input: Record<string, unknown>) => Promise<ProposeResult>

async function propose(...args: Parameters<ProposeFn>): Promise<ProposeResult> {
  const m = (await import('../src/server/ai-propose.ts')) as unknown as { proposeAiEdit?: ProposeFn }
  if (typeof m.proposeAiEdit !== 'function') throw new Error('ai-propose.ts 没有导出 proposeAiEdit')
  return m.proposeAiEdit(...args)
}

// ---------------------------------------------------------------- 记录型假网关

const NEW_HEADLINE = 'Country test headline'
const MODEL_OUT = { ops: [{ op: 'replace', path: '/content/0/props/headline', value: NEW_HEADLINE }], summary: 'Changed headline' }

interface FakeGateway {
  gateway: ModelGateway
  calls: ModelRequest[]
}

function fakeGateway(output: unknown = MODEL_OUT): FakeGateway {
  const calls: ModelRequest[] = []
  const gateway: ModelGateway = {
    async invoke<T = unknown>(request: ModelRequest): Promise<ModelResponse<T>> {
      calls.push(structuredClone(request))
      return {
        output: structuredClone(output) as T,
        endpointKey: 'fake-endpoint',
        usedFallback: false,
        usage: { inputTokens: 10, outputTokens: 10, cachedTokens: 0 },
        costMicrosUsd: 0,
        promptVersion: 'site.patch@test',
        callId: `call-${calls.length}`,
      }
    },
  }
  return { gateway, calls }
}

const samplePage = (): PageData => demoHomePage('en')

const initiatorOf = (fg: FakeGateway, i = 0): unknown => fg.calls[i]?.initiator

// ---------------------------------------------------------------- §5 第 7 条：规整函数

describe('2G-C1 normalizeInitiatorCountry：合法两位码规整为大写', () => {
  const ok: [unknown, string][] = [
    ['CN', 'CN'],
    ['cn', 'CN'],
    ['Vn', 'VN'],
    ['uS', 'US'],
    ['  de  ', 'DE'],
    ['\tjp\n', 'JP'],
    [' \r\nGb \t', 'GB'],
    ['ZZ', 'ZZ'], // 不做“国家码是否存在”的名单判断
    ['xx', 'XX'],
    ['AA', 'AA'],
  ]
  for (const [input, expected] of ok) {
    it(`${JSON.stringify(input)} → ${expected}`, async () => {
      const normalize = await proposerExport<Normalize>('normalizeInitiatorCountry')
      expect(normalize(input)).toBe(expected)
    })
  }
})

describe('2G-C2 normalizeInitiatorCountry：其余一律 null', () => {
  const bad: [string, unknown][] = [
    ['空串', ''],
    ['只有空白', '   '],
    ['一位', 'C'],
    ['三位码', 'USA'],
    ['三位小写', 'chn'],
    ['完整国名', 'China'],
    ['数字字符串', '86'],
    ['字母加数字', 'C1'],
    ['带连字符', 'C-N'],
    ['中间有空格', 'C N'],
    ['中间有制表符', 'C\tN'],
    ['全角字母', 'ＣＮ'],
    ['全角小写', 'ｃｎ'],
    ['带重音的拉丁字母', 'ÉS'],
    ['希腊字母', 'ΑΒ'],
    ['西里尔字母（形似 AB）', 'АВ'],
    ['中文', '中国'],
    ['零宽空格在中间', 'C​N'],
    ['零宽空格在前', '​CN'],
    ['零宽连接符在后', 'CN‍'],
    ['双向控制符', '‮CN'],
    ['NUL 字符', 'CN\u0000'],
    ['语言区域写法', 'en-US'],
    ['下划线区域写法', 'zh_CN'],
    ['null', null],
    ['undefined', undefined],
    ['数字', 86],
    ['NaN', Number.NaN],
    ['布尔', true],
    ['数组', ['CN']],
    ['普通对象', { country: 'CN' }],
    ['String 包装对象', new String('CN')],
    ['有 toString 的对象', { toString: () => 'CN' }],
    ['Symbol', Symbol('CN')],
  ]
  for (const [name, input] of bad) {
    it(`${name} → null`, async () => {
      const normalize = await proposerExport<Normalize>('normalizeInitiatorCountry')
      expect(normalize(input)).toBeNull()
    })
  }

  it('不抛错、不改入参对象', async () => {
    const normalize = await proposerExport<Normalize>('normalizeInitiatorCountry')
    const obj = { country: 'CN' }
    expect(() => normalize(obj)).not.toThrow()
    expect(obj).toEqual({ country: 'CN' })
  })
})

// ---------------------------------------------------------------- §5 第 8 条：createGatewayProposer

describe('2G-P1 createGatewayProposer：initiator 来自 opts.initiatorCountry', () => {
  it('不传 opts：initiator 恰为 { kind: MEMBER, country: null }（缺省行为不变）', async () => {
    const create = await proposerExport<CreateGatewayProposer>('createGatewayProposer')
    const fg = fakeGateway()
    await create(fg.gateway).propose({ page: samplePage(), instruction: 'x', locale: 'en' })
    expect(fg.calls).toHaveLength(1)
    expect(initiatorOf(fg)).toEqual({ kind: 'MEMBER', country: null })
  })

  it('传了 opts 但没有 initiatorCountry：country 为 null', async () => {
    const create = await proposerExport<CreateGatewayProposer>('createGatewayProposer')
    const fg = fakeGateway()
    await create(fg.gateway, { newIdempotencyKey: () => 'k-1' }).propose({ page: samplePage(), instruction: 'x', locale: 'en' })
    expect(initiatorOf(fg)).toEqual({ kind: 'MEMBER', country: null })
  })

  const cases: [string, unknown, string | null][] = [
    ['大写合法码', 'DE', 'DE'],
    ['小写合法码规整为大写', 'jp', 'JP'],
    ['带首尾空白', '  vn ', 'VN'],
    ['显式 null', null, null],
    ['三位码', 'USA', null],
    ['空串', '', null],
    ['全角', 'ＣＮ', null],
    ['零宽字符', 'C​N', null],
    ['非字符串（数字）', 86, null],
  ]
  for (const [name, country, expected] of cases) {
    it(`${name}：${JSON.stringify(country)} → country=${JSON.stringify(expected)}，kind 恒为 MEMBER`, async () => {
      const create = await proposerExport<CreateGatewayProposer>('createGatewayProposer')
      const fg = fakeGateway()
      await create(fg.gateway, { initiatorCountry: country }).propose({ page: samplePage(), instruction: 'x', locale: 'en' })
      expect(fg.calls).toHaveLength(1)
      expect(initiatorOf(fg)).toEqual({ kind: 'MEMBER', country: expected })
    })
  }

  it('与 newIdempotencyKey、dataLevel 同时传：三者各自生效，其余请求字段不变', async () => {
    const create = await proposerExport<CreateGatewayProposer>('createGatewayProposer')
    const fg = fakeGateway()
    await create(fg.gateway, { initiatorCountry: 'fr', newIdempotencyKey: () => 'fixed-key', dataLevel: 'PERSONAL' }).propose({
      page: samplePage(),
      instruction: 'x',
      locale: 'en',
    })
    const req = fg.calls[0]
    expect(req?.initiator).toEqual({ kind: 'MEMBER', country: 'FR' })
    expect(req?.idempotencyKey).toBe('fixed-key')
    expect(req?.dataLevel).toBe('PERSONAL')
    expect(req?.taskKey).toBe('site.patch')
    expect(req?.modality).toBe('TEXT')
  })

  it('国家只进 initiator：不进 variables（variables 仍恰为 locale、instruction、page）', async () => {
    const create = await proposerExport<CreateGatewayProposer>('createGatewayProposer')
    const fg = fakeGateway()
    await create(fg.gateway, { initiatorCountry: 'QX' }).propose({ page: samplePage(), instruction: 'hello', locale: 'en' })
    const req = fg.calls[0]
    expect(Object.keys(req?.variables ?? {}).sort()).toEqual(['instruction', 'locale', 'page'])
    expect(JSON.stringify(req?.variables)).not.toContain('QX')
  })

  it('同一提议器多次调用，每次都带同一个规整后的国家', async () => {
    const create = await proposerExport<CreateGatewayProposer>('createGatewayProposer')
    const fg = fakeGateway()
    const p = create(fg.gateway, { initiatorCountry: 'sg' })
    await p.propose({ page: samplePage(), instruction: 'a', locale: 'en' })
    await p.propose({ page: samplePage(), instruction: 'b', locale: 'zh-CN' })
    expect(fg.calls).toHaveLength(2)
    expect(initiatorOf(fg, 0)).toEqual({ kind: 'MEMBER', country: 'SG' })
    expect(initiatorOf(fg, 1)).toEqual({ kind: 'MEMBER', country: 'SG' })
  })

  it('两个提议器的国家互不串（各自闭包）', async () => {
    const create = await proposerExport<CreateGatewayProposer>('createGatewayProposer')
    const fg = fakeGateway()
    const a = create(fg.gateway, { initiatorCountry: 'DE' })
    const b = create(fg.gateway)
    await a.propose({ page: samplePage(), instruction: 'a', locale: 'en' })
    await b.propose({ page: samplePage(), instruction: 'b', locale: 'en' })
    expect(initiatorOf(fg, 0)).toEqual({ kind: 'MEMBER', country: 'DE' })
    expect(initiatorOf(fg, 1)).toEqual({ kind: 'MEMBER', country: null })
  })

  it('不改入参 opts 对象', async () => {
    const create = await proposerExport<CreateGatewayProposer>('createGatewayProposer')
    const fg = fakeGateway()
    const opts = { initiatorCountry: ' de ' }
    await create(fg.gateway, opts).propose({ page: samplePage(), instruction: 'x', locale: 'en' })
    expect(opts).toEqual({ initiatorCountry: ' de ' })
  })
})

// ---------------------------------------------------------------- §4 第 4 条：resolveAiProposer

describe('2G-R1 resolveAiProposer：第三个参数的 initiatorCountry 交给提议器', () => {
  it('model 带 initiatorCountry：mode=model，网关收到规整后的国家，幂等键与数据级别照旧', async () => {
    const resolve = await proposerExport<ResolveAiProposer>('resolveAiProposer')
    const fg = fakeGateway()
    const r = resolve(fg.gateway, 'zh-CN', { idempotencyKey: 'mk-1', dataLevel: 'INTERNAL', initiatorCountry: 'my' })
    expect(r.mode).toBe('model')
    await r.proposer.propose({ page: samplePage(), instruction: 'x', locale: 'en' })
    expect(fg.calls).toHaveLength(1)
    expect(initiatorOf(fg)).toEqual({ kind: 'MEMBER', country: 'MY' })
    expect(fg.calls[0]?.idempotencyKey).toBe('mk-1')
    expect(fg.calls[0]?.dataLevel).toBe('INTERNAL')
  })

  it('model 不带 initiatorCountry：country 为 null（既有调用方不变）', async () => {
    const resolve = await proposerExport<ResolveAiProposer>('resolveAiProposer')
    const fg = fakeGateway()
    const r = resolve(fg.gateway, 'en', { idempotencyKey: 'mk-2', dataLevel: 'PERSONAL' })
    await r.proposer.propose({ page: samplePage(), instruction: 'x', locale: 'en' })
    expect(initiatorOf(fg)).toEqual({ kind: 'MEMBER', country: null })
    expect(fg.calls[0]?.dataLevel).toBe('PERSONAL')
  })

  it('不传第三个参数：country 为 null', async () => {
    const resolve = await proposerExport<ResolveAiProposer>('resolveAiProposer')
    const fg = fakeGateway()
    await resolve(fg.gateway, 'en').proposer.propose({ page: samplePage(), instruction: 'x', locale: 'en' })
    expect(initiatorOf(fg)).toEqual({ kind: 'MEMBER', country: null })
  })

  it('initiatorCountry 非法（三位码）：country 为 null', async () => {
    const resolve = await proposerExport<ResolveAiProposer>('resolveAiProposer')
    const fg = fakeGateway()
    await resolve(fg.gateway, 'en', { idempotencyKey: 'mk-3', dataLevel: 'INTERNAL', initiatorCountry: 'VNM' }).proposer.propose({
      page: samplePage(),
      instruction: 'x',
      locale: 'en',
    })
    expect(initiatorOf(fg)).toEqual({ kind: 'MEMBER', country: null })
  })

  it('没有网关：仍是沙盒（带国家也一样），notice 照旧', async () => {
    const resolve = await proposerExport<ResolveAiProposer>('resolveAiProposer')
    const r = resolve(null, 'en', { idempotencyKey: 'mk-4', dataLevel: 'INTERNAL', initiatorCountry: 'DE' })
    expect(r.mode).toBe('sandbox')
    if (r.mode !== 'sandbox') return
    expect(r.notice).toBe(MESSAGES.en.editor.aiSandboxNotice)
  })
})

// ---------------------------------------------------------------- §4 第 5 条、§5 第 8–9 条：proposeAiEdit（PGlite）

let w: World

beforeAll(async () => {
  w = await createWorld()
}, 120_000)

afterAll(async () => {
  await w?.close()
})

function input(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    data: toPuckData(demoHomePage('en')),
    instruction: 'change the headline please',
    locale: 'en',
    requestKey: randomUUID(),
    ...over,
  }
}

const deps = (fg: FakeGateway | null, over: Partial<Deps> = {}): Deps => ({
  db: w.t.db,
  gateway: fg?.gateway ?? null,
  uiLocale: 'zh-CN',
  allowSandbox: false,
  ...over,
})

async function expectModelOk(r: ProposeResult): Promise<void> {
  expect(r, JSON.stringify(r)).toMatchObject({ ok: true, sandbox: false })
  if (r.ok) expect(r.data.content[0]?.props.headline).toBe(NEW_HEADLINE)
}

const runCount = async (tenantId: string): Promise<number> =>
  Number((await w.q(`SELECT count(*)::text AS n FROM workflow_run WHERE tenant_id = $1`, [tenantId]))[0]?.n)

describe('2G-S1 proposeAiEdit：会话国家透传到网关', () => {
  const cases: [string, Record<string, unknown>, string | null][] = [
    ['会话带大写合法码', { country: 'VN' }, 'VN'],
    ['会话带小写合法码（规整为大写）', { country: 'de' }, 'DE'],
    ['会话带首尾空白', { country: ' jp ' }, 'JP'],
    ['会话没有 country 字段（缺省）', {}, null],
    ['会话 country 为 null', { country: null }, null],
    ['会话 country 为 undefined', { country: undefined }, null],
    ['会话 country 为三位码', { country: 'VNM' }, null],
    ['会话 country 为国名', { country: 'Vietnam' }, null],
    ['会话 country 为空串', { country: '' }, null],
    ['会话 country 为全角', { country: 'ＶＮ' }, null],
    ['会话 country 非字符串', { country: 84 }, null],
  ]
  for (const [name, extra, expected] of cases) {
    it(`${name} → initiator = { kind: MEMBER, country: ${JSON.stringify(expected)} }`, async () => {
      const a = await seedTenant(w)
      const fg = fakeGateway()
      const r = await propose(deps(fg), { ...a.session, ...extra }, input())
      await expectModelOk(r)
      expect(fg.calls).toHaveLength(1)
      expect(initiatorOf(fg)).toEqual({ kind: 'MEMBER', country: expected })
    })
  }
})

describe('2G-S2 proposeAiEdit：国家只取会话，输入里伪造的 country 被忽略（§4 第 5 条、§5 第 9 条）', () => {
  it('会话没有国家，输入带 country=US：网关收到 null', async () => {
    const a = await seedTenant(w)
    const fg = fakeGateway()
    const r = await propose(deps(fg), a.session, input({ country: 'US' }))
    await expectModelOk(r)
    expect(initiatorOf(fg)).toEqual({ kind: 'MEMBER', country: null })
  })

  it('会话国家 DE，输入带 country=US：网关收到 DE', async () => {
    const a = await seedTenant(w)
    const fg = fakeGateway()
    const r = await propose(deps(fg), { ...a.session, country: 'DE' }, input({ country: 'US' }))
    await expectModelOk(r)
    expect(initiatorOf(fg)).toEqual({ kind: 'MEMBER', country: 'DE' })
  })

  it('会话国家非法，输入带合法 country=US：不拿输入兜底，网关收到 null', async () => {
    const a = await seedTenant(w)
    const fg = fakeGateway()
    const r = await propose(deps(fg), { ...a.session, country: 'XYZ' }, input({ country: 'US' }))
    await expectModelOk(r)
    expect(initiatorOf(fg)).toEqual({ kind: 'MEMBER', country: null })
  })

  it('输入伪造 initiator 对象（kind=SYSTEM、country=US）：网关仍收到 MEMBER 与会话国家', async () => {
    const a = await seedTenant(w)
    const fg = fakeGateway()
    const r = await propose(deps(fg), { ...a.session, country: 'sg' }, input({ initiator: { kind: 'SYSTEM', country: 'US' }, initiatorCountry: 'US' }))
    await expectModelOk(r)
    expect(initiatorOf(fg)).toEqual({ kind: 'MEMBER', country: 'SG' })
  })

  it('伪造国家也不进模型变量', async () => {
    const a = await seedTenant(w)
    const fg = fakeGateway()
    await propose(deps(fg), a.session, input({ country: 'QZ' }))
    expect(JSON.stringify(fg.calls[0]?.variables)).not.toContain('"QZ"')
  })

  it('不改入参会话对象', async () => {
    const a = await seedTenant(w)
    const fg = fakeGateway()
    const session = { ...a.session, country: ' de ' }
    await propose(deps(fg), session, input())
    expect(session).toEqual({ ...a.session, country: ' de ' })
  })
})

describe('2G-S3 proposeAiEdit：重放与跨租户', () => {
  it('同一请求键重放三次：网关只被调用一次（带会话国家），workflow_run 只有一行，其余返回重复请求文案', async () => {
    const a = await seedTenant(w)
    const fg = fakeGateway()
    const key = randomUUID()
    const session = { ...a.session, country: 'th' }
    const first = await propose(deps(fg), session, input({ requestKey: key }))
    await expectModelOk(first)
    for (let i = 0; i < 2; i++) {
      const again = await propose(deps(fg), session, input({ requestKey: key }))
      expect(again).toEqual({ ok: false, issues: [MESSAGES['zh-CN'].editor.aiErrDuplicateRequest] })
    }
    expect(fg.calls).toHaveLength(1)
    expect(initiatorOf(fg)).toEqual({ kind: 'MEMBER', country: 'TH' })
    expect(await runCount(a.tenantId)).toBe(1)
  })

  it('两个租户交替调用：各自网关只收到自己会话的国家，运行记录各在各的租户', async () => {
    const a = await seedTenant(w)
    const b = await seedTenant(w)
    const fa = fakeGateway()
    const fb = fakeGateway()
    await expectModelOk(await propose(deps(fa), { ...a.session, country: 'DE' }, input()))
    await expectModelOk(await propose(deps(fb), { ...b.session, country: 'JP' }, input()))
    await expectModelOk(await propose(deps(fa), { ...a.session, country: 'DE' }, input()))
    await expectModelOk(await propose(deps(fb), b.session, input()))
    expect(fa.calls.map((c) => c.initiator)).toEqual([
      { kind: 'MEMBER', country: 'DE' },
      { kind: 'MEMBER', country: 'DE' },
    ])
    expect(fb.calls.map((c) => c.initiator)).toEqual([
      { kind: 'MEMBER', country: 'JP' },
      { kind: 'MEMBER', country: null },
    ])
    expect(await runCount(a.tenantId)).toBe(2)
    expect(await runCount(b.tenantId)).toBe(2)
  })

  it('会话带国家也不能越租户：B 的成员拿着 A 的 tenantId 发起，网关 0 调用、A 没有运行记录', async () => {
    const a = await seedTenant(w)
    const b = await seedTenant(w)
    const fg = fakeGateway()
    const r = await propose(deps(fg), { tenantId: a.tenantId, userId: b.userId, country: 'DE' }, input())
    expect(r.ok).toBe(false)
    expect(fg.calls).toHaveLength(0)
    expect(await runCount(a.tenantId)).toBe(0)
  })
})

describe('2G-S4 沙盒路径不受影响（§4 第 6 条）', () => {
  it('没有网关且允许沙盒：会话带国家照常走沙盒，sandbox=true，notice 为界面语言的沙盒提示', async () => {
    const a = await seedTenant(w)
    const r = await propose(deps(null, { allowSandbox: true, uiLocale: 'en' }), { ...a.session, country: 'DE' }, input({ country: 'US' }))
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true, sandbox: true, notice: MESSAGES.en.editor.aiSandboxNotice })
    expect(await runCount(a.tenantId)).toBe(0)
  })

  it('没有网关且不允许沙盒：带国家也明确说不可用', async () => {
    const a = await seedTenant(w)
    const r = await propose(deps(null), { ...a.session, country: 'DE' }, input())
    expect(r).toEqual({ ok: false, issues: [MESSAGES['zh-CN'].editor.aiErrUnavailable] })
  })
})
