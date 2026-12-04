// FU-C3-PUCK-D-GW 第一批验收（规格 docs/engineering/FU-C3-PUCK-D-GW-SPEC.md §5.3、§7、§8、§9；§12 D 请求级幂等、E 错误脱敏 30–31、F 35 端到端）。
// 由非实现方编写并锁定，实现者不得修改。
//
// 被测入口：apps/admin/src/server/ai-propose.ts 的 proposeAiEdit。网关用 createSessionModelGateway 加假传输（D、F），
// 或直接注入一个会抛错的假 ModelGateway（E）。数据库只在 PGlite 上跑，未在真实 PostgreSQL 上验证；PGlite 单会话串行，
// “同时发两次”只能验证串行化之后的语义，验证不了真库上的并发。
//
// 假设（规格没写死的地方）：
// - 租户没有站点时按演示首页做基线（既有行为），所以 workflow_run.input 是 { siteId: null, pageId: null, locale }。
// - workflow_run.output 成功时恰好是 { callId: <字符串> }；trigger_info 恰好是 { source, userId }。
// - 提议器抛普通 Error（非 AppError）时 workflow_run.error 记 'internal'（toAppError 的收敛结果）。
// - 返回的 issues 恰好只有一条对应文案（toEqual([文案])）。
// - 沙盒模式返回的 notice 等于 MESSAGES[uiLocale].editor.aiSandboxNotice。

import { randomUUID } from 'node:crypto'
import { AppError, ERROR_CODES, type ErrorCode, type ModelGateway, type ModelRequest } from '@platform/core'
import type { Db } from '@platform/db'
import { MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { demoHomePage } from '../src/app/editor/demo-page.ts'
import { toPuckData } from '../src/editor/puck-data.ts'
import {
  createWorld,
  fakeTransport,
  INSTRUCTION_MARK,
  modelCalls,
  PAGE_MARK,
  seedTenant,
  sessionGateway,
  stateOf,
  type TenantFx,
  type TransportReq,
  USAGE,
  usageCharges,
  type World,
} from './fu-c3-puck-d-gw-fixtures.ts'

let w: World

beforeAll(async () => {
  w = await createWorld()
}, 120_000)

afterAll(async () => {
  await w?.close()
})

// ---------------------------------------------------------------- 被测模块（动态加载）

type Ui = 'zh-CN' | 'en'
interface Deps {
  db: Db | null
  gateway: ModelGateway | null
  uiLocale: Ui
  allowSandbox: boolean
}
type ProposeResult =
  | { ok: true; sandbox: boolean; notice?: string; data: { content: { type: string; props: Record<string, unknown> }[]; root: unknown }; summary: string }
  | { ok: false; issues: string[] }
type ProposeFn = (
  deps: Deps,
  session: { tenantId: string; userId: string },
  input: { data: unknown; instruction: unknown; locale: unknown; requestKey: unknown },
) => Promise<ProposeResult>

async function propose(...args: Parameters<ProposeFn>): Promise<ProposeResult> {
  const m = (await import('../src/server/ai-propose.ts')) as unknown as { proposeAiEdit?: ProposeFn }
  if (typeof m.proposeAiEdit !== 'function') throw new Error('ai-propose.ts 没有导出 proposeAiEdit')
  return m.proposeAiEdit(...args)
}

// ---------------------------------------------------------------- 夹具

const ed = (ui: Ui, key: string): string => {
  const v = (MESSAGES[ui].editor as unknown as Record<string, string | undefined>)[key]
  if (typeof v !== 'string' || v.trim() === '') throw new Error(`MESSAGES.${ui}.editor.${key} 不存在`)
  return v
}

const NEW_HEADLINE = 'Brand new headline'
const MODEL_OUT = { ops: [{ op: 'replace', path: '/content/0/props/headline', value: NEW_HEADLINE }], summary: 'Changed headline' }

function pageWith(mut?: (p: PageData) => void): PageData {
  const p = demoHomePage('en')
  const hero = (p.content as unknown as { type: string; props: Record<string, unknown> }[])[0]
  if (!hero || hero.type !== 'Hero') throw new Error('演示首页的第一个区块应当是 Hero')
  hero.props.subheadline = `Factory direct ${PAGE_MARK}`
  mut?.(p)
  return p
}

function input(over: Partial<{ data: unknown; instruction: unknown; locale: unknown; requestKey: unknown }> = {}) {
  return {
    data: toPuckData(pageWith()),
    instruction: `change the headline please ${INSTRUCTION_MARK}`,
    locale: 'en',
    requestKey: randomUUID(),
    ...over,
  }
}

function modelTransport(out: unknown = MODEL_OUT) {
  return fakeTransport(() => ({ rawText: JSON.stringify(out), parsedJson: out, usage: { ...USAGE } }))
}

function deps(tn: TenantFx, ft = modelTransport(), over: Partial<Deps> = {}): Deps {
  return { db: w.t.db, gateway: sessionGateway(w, tn.session, ft), uiLocale: 'zh-CN', allowSandbox: false, ...over }
}

async function runs(tenantId: string): Promise<Record<string, any>[]> {
  return w.q(
    `SELECT id::text, workflow_key, workflow_version, status, priority_class, trigger_info, input, output, error,
            cost_micros::text AS cost_micros, budget_micros::text AS budget_micros, idempotency_key, finished_at, t::text AS whole
     FROM workflow_run t WHERE tenant_id = $1 ORDER BY started_at, id`,
    [tenantId],
  )
}

function expectIssues(r: ProposeResult, expected: string): void {
  expect(r.ok).toBe(false)
  expect((r as { issues: string[] }).issues).toEqual([expected])
}

// ---------------------------------------------------------------- D. 请求级幂等

describe('GW-D23 带合法请求键的一次调用', () => {
  it('workflow_run 一行（W3_SITE_AI_EDIT、INTERACTIVE、SUCCEEDED、finished_at 非空、cost 等于调用记录）；model_call 指向它', async () => {
    const a = await seedTenant(w)
    const ft = modelTransport()
    const key = randomUUID()
    const r = await propose(deps(a, ft), a.session, input({ requestKey: key }))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.sandbox).toBe(false)
    expect(r.data.content[0]?.props.headline).toBe(NEW_HEADLINE)
    expect(ft.calls).toHaveLength(1)

    const rs = await runs(a.tenantId)
    expect(rs).toHaveLength(1)
    const run = rs[0]!
    expect(run.workflow_key).toBe('W3_SITE_AI_EDIT')
    expect(run.workflow_version).toBe('1')
    expect(run.priority_class).toBe('INTERACTIVE')
    expect(run.status).toBe('SUCCEEDED')
    expect(run.finished_at).not.toBeNull()
    expect(run.error).toBeNull()
    expect(Number(run.budget_micros)).toBe(1_000_000)
    expect(run.idempotency_key).toBe(`site.ai_edit:${a.userId}:${key}`)
    expect(Object.keys(run.output ?? {})).toEqual(['callId'])
    expect(typeof run.output?.callId).toBe('string')

    const mc = await modelCalls(w, a.tenantId)
    expect(mc).toHaveLength(1)
    expect(mc[0]?.run_id).toBe(run.id)
    expect(mc[0]?.idempotency_key).toBe(`wf:${run.id}:propose`)
    expect(mc[0]?.data_level).toBe('INTERNAL')
    expect(Number(run.cost_micros)).toBe(Number(mc[0]?.cost_micros))
    expect(Number(run.cost_micros)).toBeGreaterThan(0)
    const uc = await usageCharges(w, a.tenantId)
    expect(uc).toHaveLength(1)
    expect(uc[0]?.idempotency_key).toBe(`wf:${run.id}:propose`)
  })

  it('请求键是大写的 UUID：入库前转小写', async () => {
    const a = await seedTenant(w)
    const key = randomUUID()
    const r = await propose(deps(a), a.session, input({ requestKey: key.toUpperCase() }))
    expect(r.ok).toBe(true)
    expect((await runs(a.tenantId))[0]?.idempotency_key).toBe(`site.ai_edit:${a.userId}:${key.toLowerCase()}`)
    // 同一个键换成小写再来一次：仍是重复提交
    const ft = modelTransport()
    expectIssues(await propose(deps(a, ft), a.session, input({ requestKey: key.toLowerCase() })), ed('zh-CN', 'aiErrDuplicateRequest'))
    expect(ft.calls).toHaveLength(0)
  })

  it('审查不通过也算运行成功结束：workflow_run SUCCEEDED，调用已计费', async () => {
    const a = await seedTenant(w)
    const ft = modelTransport({ ops: [{ op: 'replace', path: '/meta/owner', value: 'x' }], summary: 'bad path' })
    const r = await propose(deps(a, ft), a.session, input())
    expect(r.ok).toBe(false)
    const rs = await runs(a.tenantId)
    expect(rs).toHaveLength(1)
    expect(rs[0]?.status).toBe('SUCCEEDED')
    expect((await stateOf(w, a.tenantId)).usageCharges).toBe(1)
  })

  it('没有 page.edit 写权限的角色（VIEWER）：不登记、不调模型', async () => {
    const a = await seedTenant(w, { role: 'VIEWER' })
    const ft = modelTransport()
    const r = await propose(deps(a, ft), a.session, input())
    expect(r.ok).toBe(false)
    expect(ft.calls).toHaveLength(0)
    expect(await runs(a.tenantId)).toHaveLength(0)
  })
})

describe('GW-D24 同一请求键再调一次：只生效一次', () => {
  for (const ui of ['zh-CN', 'en'] as const) {
    it(`串行重放三次（界面 ${ui}）：传输只被调一次、只有一笔扣费；之后每次都是重复提交`, async () => {
      const a = await seedTenant(w)
      const ft = modelTransport()
      const d = deps(a, ft, { uiLocale: ui })
      const key = randomUUID()
      const first = await propose(d, a.session, input({ requestKey: key }))
      expect(first.ok).toBe(true)
      for (let i = 0; i < 3; i++) expectIssues(await propose(d, a.session, input({ requestKey: key })), ed(ui, 'aiErrDuplicateRequest'))
      expect(ft.calls).toHaveLength(1)
      const s = await stateOf(w, a.tenantId)
      expect(s.usageCharges).toBe(1)
      expect(s.modelCalls).toBe(1)
      expect(s.runs).toBe(1)
    })
  }

  it('用 Promise.all 同时发两次：一个成功、一个重复提交；传输只被调一次、只有一笔扣费', async () => {
    const a = await seedTenant(w)
    const ft = modelTransport()
    const d = deps(a, ft)
    const key = randomUUID()
    const rs = await Promise.all([propose(d, a.session, input({ requestKey: key })), propose(d, a.session, input({ requestKey: key }))])
    expect(rs.filter((r) => r.ok)).toHaveLength(1)
    const dup = rs.find((r) => !r.ok)
    expect(dup).toBeDefined()
    expectIssues(dup!, ed('zh-CN', 'aiErrDuplicateRequest'))
    expect(ft.calls).toHaveLength(1)
    const s = await stateOf(w, a.tenantId)
    expect(s.usageCharges).toBe(1)
    expect(s.runs).toBe(1)
  })

  it('另一个租户用同一个请求键不受影响', async () => {
    const a = await seedTenant(w)
    const b = await seedTenant(w)
    const key = randomUUID()
    expect((await propose(deps(a), a.session, input({ requestKey: key }))).ok).toBe(true)
    expect((await propose(deps(b), b.session, input({ requestKey: key }))).ok).toBe(true)
    expect((await stateOf(w, b.tenantId)).usageCharges).toBe(1)
  })
})

describe('GW-D25 换一个请求键', () => {
  it('正常再调一次、再扣一次；两次运行各自对应各自的调用记录', async () => {
    const a = await seedTenant(w)
    const ft = modelTransport()
    const d = deps(a, ft)
    expect((await propose(d, a.session, input())).ok).toBe(true)
    expect((await propose(d, a.session, input())).ok).toBe(true)
    expect(ft.calls).toHaveLength(2)
    const s = await stateOf(w, a.tenantId)
    expect(s.usageCharges).toBe(2)
    const rs = await runs(a.tenantId)
    expect(rs).toHaveLength(2)
    const mc = await modelCalls(w, a.tenantId)
    expect(new Set(mc.map((m) => m.run_id))).toEqual(new Set(rs.map((r) => r.id)))
  })
})

describe('GW-D26 有网关而请求键缺失或不是 UUID', () => {
  for (const [name, key] of [
    ['缺失', undefined],
    ['null', null],
    ['空串', ''],
    ['不是 UUID', 'not-a-uuid'],
    ['UUID 少一位', randomUUID().slice(0, 35)],
    ['数字', 12345],
    ['UUID 前后带空格', ` ${randomUUID()} `],
  ] as const) {
    it(`${name}：返回 aiErrMissingRequestKey，不登记、不调模型`, async () => {
      const a = await seedTenant(w)
      const ft = modelTransport()
      for (const ui of ['zh-CN', 'en'] as const) {
        expectIssues(await propose(deps(a, ft, { uiLocale: ui }), a.session, input({ requestKey: key })), ed(ui, 'aiErrMissingRequestKey'))
      }
      expect(ft.calls).toHaveLength(0)
      expect(await runs(a.tenantId)).toHaveLength(0)
      expect((await stateOf(w, a.tenantId)).modelCalls).toBe(0)
    })
  }
})

describe('GW-D27 模型路径失败', () => {
  it('余额为 0：返回 aiErrInsufficientBalance；workflow_run 记 FAILED，error 只是错误码', async () => {
    const a = await seedTenant(w, { balance: 0 })
    const ft = modelTransport()
    const r = await propose(deps(a, ft, { uiLocale: 'en' }), a.session, input())
    expectIssues(r, ed('en', 'aiErrInsufficientBalance'))
    expect(ft.calls).toHaveLength(0)
    const rs = await runs(a.tenantId)
    expect(rs).toHaveLength(1)
    expect(rs[0]?.status).toBe('FAILED')
    expect(rs[0]?.error).toBe('insufficient_balance')
    expect(rs[0]?.finished_at).not.toBeNull()
    expect(Number(rs[0]?.cost_micros)).toBe(0)
  })

  it('同一请求键失败后再提交：仍是重复提交，不再调模型', async () => {
    const a = await seedTenant(w, { balance: 0 })
    const key = randomUUID()
    await propose(deps(a), a.session, input({ requestKey: key }))
    const ft = modelTransport()
    expectIssues(await propose(deps(a, ft), a.session, input({ requestKey: key })), ed('zh-CN', 'aiErrDuplicateRequest'))
    expect(ft.calls).toHaveLength(0)
  })
})

describe('GW-D28 没有网关', () => {
  it('allowSandbox = true：走沙盒提议器（sandbox: true，带提示），不写 workflow_run；不要求请求键', async () => {
    const a = await seedTenant(w)
    for (const ui of ['zh-CN', 'en'] as const) {
      const r = await propose(
        { db: w.t.db, gateway: null, uiLocale: ui, allowSandbox: true },
        a.session,
        input({ instruction: 'change the headline to Hello Sandbox', requestKey: undefined }),
      )
      expect(r.ok).toBe(true)
      if (!r.ok) continue
      expect(r.sandbox).toBe(true)
      expect(r.notice).toBe(ed(ui, 'aiSandboxNotice'))
      expect(r.data.content[0]?.props.headline).toBe('Hello Sandbox')
    }
    expect(await runs(a.tenantId)).toHaveLength(0)
    expect((await stateOf(w, a.tenantId)).modelCalls).toBe(0)
  })

  it('allowSandbox = false：返回 aiErrUnavailable，不走沙盒、不写 workflow_run', async () => {
    const a = await seedTenant(w)
    for (const ui of ['zh-CN', 'en'] as const) {
      const r = await propose(
        { db: w.t.db, gateway: null, uiLocale: ui, allowSandbox: false },
        a.session,
        input({ instruction: 'change the headline to Hello Sandbox' }),
      )
      expectIssues(r, ed(ui, 'aiErrUnavailable'))
    }
    expect(await runs(a.tenantId)).toHaveLength(0)
  })
})

describe('GW-D29 workflow_run 里只有编号与来源', () => {
  it('trigger_info 恰是 { source, userId }，input 恰是 { siteId, pageId, locale }；整行搜不到指令与页面标记串', async () => {
    const a = await seedTenant(w)
    expect((await propose(deps(a), a.session, input())).ok).toBe(true)
    const run = (await runs(a.tenantId))[0]!
    expect(run.trigger_info).toEqual({ source: 'admin.editor.ai_panel', userId: a.userId })
    expect(run.input).toEqual({ siteId: null, pageId: null, locale: 'en' })
    expect(String(run.whole)).not.toContain(INSTRUCTION_MARK)
    expect(String(run.whole)).not.toContain(PAGE_MARK)
    expect(String(run.whole)).not.toContain(NEW_HEADLINE)
  })
})

// ---------------------------------------------------------------- E. 错误脱敏

const ENDPOINT_KEY = 'deepseek-chat-cn'
const PROVIDER = 'deepseek'
const DETAIL_MARK = 'DETAIL-MARKER-41f0c'

const MAPPED: Partial<Record<ErrorCode, string>> = {
  insufficient_balance: 'aiErrInsufficientBalance',
  budget_exceeded: 'aiErrBudgetExceeded',
  consent_required: 'aiErrConsentRequired',
  eligibility_required: 'aiErrEligibilityRequired',
  data_level_forbidden: 'aiErrDataLevelForbidden',
  not_found: 'aiErrModelNotReady',
  precondition_failed: 'aiErrModelNotReady',
  forbidden: 'aiErrModelNotReady',
  conflict: 'aiErrDuplicateRequest',
  idempotency_conflict: 'aiErrDuplicateRequest',
  rate_limited: 'aiErrRateLimited',
}
const expectedKey = (code: ErrorCode): string => MAPPED[code] ?? 'aiErrTryAgain'

function throwingGateway(err: unknown): { gateway: ModelGateway; calls: ModelRequest[] } {
  const calls: ModelRequest[] = []
  return {
    calls,
    gateway: {
      async invoke(req) {
        calls.push(structuredClone(req))
        throw err
      },
    },
  }
}

describe('GW-E30 网关抛 AppError：按错误码给文案，不带端点、供应商与 details', () => {
  let a: TenantFx
  beforeAll(async () => {
    a = await seedTenant(w)
  })

  for (const code of Object.keys(ERROR_CODES) as ErrorCode[]) {
    for (const ui of ['zh-CN', 'en'] as const) {
      it(`${code}（${ui}）→ ${expectedKey(code)}`, async () => {
        const err = new AppError(code, `model endpoint not found: ${ENDPOINT_KEY} via provider ${PROVIDER}`, { endpoint: ENDPOINT_KEY, note: DETAIL_MARK })
        const g = throwingGateway(err)
        const r = await propose({ db: w.t.db, gateway: g.gateway, uiLocale: ui, allowSandbox: false }, a.session, input())
        expect(g.calls).toHaveLength(1)
        expectIssues(r, ed(ui, expectedKey(code)))
        const text = JSON.stringify(r)
        expect(text).not.toContain(ENDPOINT_KEY)
        expect(text).not.toContain(PROVIDER)
        expect(text).not.toContain(DETAIL_MARK)
      })
    }
  }

  it('失败的运行记 FAILED，error 只是错误码（不含消息与 details）', async () => {
    const b = await seedTenant(w)
    const g = throwingGateway(new AppError('consent_required', `active CN processing consent is required for ${PROVIDER}`, { note: DETAIL_MARK }))
    await propose({ db: w.t.db, gateway: g.gateway, uiLocale: 'zh-CN', allowSandbox: false }, b.session, input())
    const rs = await runs(b.tenantId)
    expect(rs).toHaveLength(1)
    expect(rs[0]?.status).toBe('FAILED')
    expect(rs[0]?.error).toBe('consent_required')
    expect(String(rs[0]?.whole)).not.toContain(DETAIL_MARK)
    expect(String(rs[0]?.whole)).not.toContain(PROVIDER)
  })

  it('网关请求带上登记出来的模型调用键 wf:<runId>:propose', async () => {
    const b = await seedTenant(w)
    const g = throwingGateway(new AppError('rate_limited', 'slow down'))
    await propose({ db: w.t.db, gateway: g.gateway, uiLocale: 'zh-CN', allowSandbox: false }, b.session, input())
    const run = (await runs(b.tenantId))[0]!
    expect(g.calls[0]?.idempotencyKey).toBe(`wf:${run.id}:propose`)
  })
})

describe('GW-E31 网关抛普通 Error', () => {
  it('返回 aiErrTryAgain，搜不到原消息；运行记 FAILED / internal', async () => {
    const b = await seedTenant(w)
    const secret = `relation secret_internal_table at /srv/app ${ENDPOINT_KEY}`
    for (const ui of ['zh-CN', 'en'] as const) {
      const g = throwingGateway(new Error(secret))
      const r = await propose({ db: w.t.db, gateway: g.gateway, uiLocale: ui, allowSandbox: false }, b.session, input())
      expectIssues(r, ed(ui, 'aiErrTryAgain'))
      const text = JSON.stringify(r)
      expect(text).not.toContain('secret_internal_table')
      expect(text).not.toContain(ENDPOINT_KEY)
    }
    const rs = await runs(b.tenantId)
    expect(rs.map((r) => [r.status, r.error])).toEqual([
      ['FAILED', 'internal'],
      ['FAILED', 'internal'],
    ])
  })
})

// ---------------------------------------------------------------- F35. 数据级别端到端

describe('GW-F35 页面里有联系方式：按 PERSONAL 走，入模前脱敏、出模后还原', () => {
  const EMAIL = 'sales.gw@acme-lamps.example'

  it('假传输收不到邮箱明文；输出里带回的占位符在预览里还原；model_call.data_level = PERSONAL', async () => {
    const a = await seedTenant(w)
    const ft = fakeTransport((req: TransportReq) => {
      const page = String(req.variables.page ?? '')
      const ph = /\[\[PII_EMAIL_\d+\]\]/.exec(page)?.[0] ?? 'NO-PLACEHOLDER'
      const out = { ops: [{ op: 'replace', path: '/content/0/props/headline', value: `Mail ${ph} now` }], summary: 'Changed headline' }
      return { rawText: JSON.stringify(out), parsedJson: out, usage: { ...USAGE } }
    })
    const data = toPuckData(
      pageWith((p) => {
        ;(p.content as unknown as { props: Record<string, unknown> }[])[0]!.props.headline = `Write to ${EMAIL} today`
      }),
    )
    const r = await propose(deps(a, ft), a.session, input({ data }))
    expect(ft.calls).toHaveLength(1)
    const sent = JSON.stringify(ft.calls[0]?.variables)
    expect(sent).not.toContain(EMAIL)
    expect(sent).toMatch(/\[\[PII_EMAIL_\d+\]\]/)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.data.content[0]?.props.headline).toBe(`Mail ${EMAIL} now`)
    const mc = await modelCalls(w, a.tenantId)
    expect(mc.map((m) => m.data_level)).toEqual(['PERSONAL'])
    // 表里同样没有明文
    for (const tbl of ['model_call', 'usage_charge', 'workflow_run']) {
      const rows = await w.q(`SELECT t::text AS row FROM ${tbl} t WHERE tenant_id = $1`, [a.tenantId])
      for (const row of rows) expect(String(row.row)).not.toContain(EMAIL)
    }
  })

  it('指令里带手机号：同样按 PERSONAL，传输收到的指令里没有号码明文', async () => {
    const a = await seedTenant(w)
    const ft = modelTransport()
    const r = await propose(deps(a, ft), a.session, input({ instruction: 'Add our hotline +84 912 345 678 to the hero' }))
    expect(r.ok).toBe(true)
    expect(JSON.stringify(ft.calls[0]?.variables)).not.toContain('912 345 678')
    expect((await modelCalls(w, a.tenantId)).map((m) => m.data_level)).toEqual(['PERSONAL'])
  })
})
