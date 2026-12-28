// The amount a member confirmed only answers the server's own question. It never lowers what a call costs: not on the
// reply draft, the product copy, the translation or the editor edit. Real routes and migrations; only the model is stubbed.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST as replyPost } from '@/app/api/merchant/inquiries/[inquiryId]/ai-draft/route'
import { POST as draftPost } from '@/app/api/merchant/products/[productId]/copy/[locale]/ai-draft/route'
import { POST as translatePost } from '@/app/api/merchant/products/[productId]/copy/[locale]/ai-translate/route'
import { aiProposeAction } from '@/app/editor/actions'
import { demoHomePage } from '@/app/editor/demo-page'
import { toPuckData } from '@/editor/puck-data'
import { createHomeDraft } from '@/server/pages'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session, requireSession: async () => who.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

const uid = (n: number) => `a1000000-5555-4000-8000-${String(n).padStart(12, '0')}`
const people = {
  boss: { tenantId: uid(1), userId: uid(11) },
  viewer: { tenantId: uid(1), userId: uid(12) },
  poor: { tenantId: uid(2), userId: uid(13) },
}
const PRODUCT = uid(31)

const honest = {
  title: 'FL-200 LED floodlight',
  description: 'The FL-200 has a beam angle of %angle%.',
  sellingPoints: ['%angle% beam angle', 'CE certified', 'Five-year warranty'],
  applications: ['Warehouses'],
}
const translated = { title: '{{t1}} LED 投光灯', description: '{{t1}} 光束角 {{t2}} 度。', sellingPoints: ['功率 90 W'], applications: ['仓库'] }

const contents: readonly (readonly [string, unknown])[] = [
  ['You translate product copy', translated],
  ['"subject"', { subject: 'Re: your inquiry', body: 'Hello, we will confirm and reply.', translation: '' }],
  ['"ops"', { ops: [{ op: 'replace', path: '/root/props/title', value: 'LED' }], summary: 's' }],
]
const INQUIRY = uid(41)

describe('the confirmed amount', () => {
  let tdb: TestDb
  let staffId = ''
  let sent: string[] = []
  let promptTokens = 1000
  let answer: () => Response = () => new Response()
  const sql = <R = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [people.boss.tenantId, people.boss.userId])
      return (await tx.query<R>(text, values)).rows
    })
  const balance = async () =>
    Number((await sql<{ b: string }>('SELECT available_micros::text AS b FROM balance_gate WHERE tenant_id = $1::uuid', [people.boss.tenantId]))[0]?.b ?? 0)
  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubGlobal('fetch', async (_url: unknown, init?: RequestInit) => {
      sent.push(String(init?.body))
      const asked = String(init?.body)
      const content = contents.find(([mark]) => asked.includes(mark) || asked.includes(mark.replaceAll('"', '\\"')))?.[1] ?? honest
      answer = () =>
        Response.json({ choices: [{ message: { content: JSON.stringify(content) } }], usage: { prompt_tokens: promptTokens, completion_tokens: 500 } })
      const response = answer()
      const vars = JSON.parse((JSON.parse(String(init?.body)) as { messages: { content: string }[] }).messages[1]?.content ?? '{}') as {
        values?: { id: string; value: string }[]
        requested?: { id: string; value: string }[]
      }
      const id = (list: { id: string; value: string }[] | undefined, value: string) => `{{${list?.find((v) => v.value === value)?.id ?? 'missing'}}}`
      return new Response((await response.text()).replaceAll('%angle%', id(vars.values, '60 degrees')), { status: response.status, headers: response.headers })
    })
    tdb = await createTestDb()
    who.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    staffId = uid(90)
    await sql("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'staff@x.test', 'staff')", [staffId])
    await sql("INSERT INTO staff_account (user_id, role) VALUES ($1::uuid, 'PLATFORM_ADMIN')", [staffId])
    for (const [tenantId, slug] of [
      [people.boss.tenantId, 'acme'],
      [people.poor.tenantId, 'poorco'],
    ])
      await sql(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, 'Acme', 'Acme', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenantId, slug],
      )
    for (const [p, name, role] of [
      [people.boss, 'boss', 'OWNER'],
      [people.viewer, 'viewer', 'VIEWER'],
      [people.poor, 'poor', 'OWNER'],
    ] as const) {
      await sql('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [p.userId, `${name}@x.test`])
      await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [p.tenantId, p.userId, role])
    }
    const list = uid(91)
    await sql("INSERT INTO price_list (id, version, status, markup_bps, effective_from, change_note) VALUES ($1, 1, 'DRAFT', 3000, now(), 't')", [list])
    const endpoint = uid(92)
    await sql(
      `INSERT INTO model_endpoint (id, key, provider, model, base_url, hosting, data_region, allows_personal_data, enabled)
       VALUES ($1, 'neutral-text', 'neutral', 'neutral-text', 'https://models.neutral-host.test/v1', 'VENDOR', 'SG', true, true)`,
      [endpoint],
    )
    await sql(
      `INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, model_endpoint_id, provider, model, data_region,
         input_cost_per_mtok_micros, output_cost_per_mtok_micros, cached_cost_per_mtok_micros,
         input_price_per_mtok_micros, output_price_per_mtok_micros, cached_price_per_mtok_micros)
       VALUES ($1::uuid, 3000, 'MODEL', 'neutral-text', 'TOKEN', $2::uuid, 'neutral', 'neutral-text', 'SG',
         1000000, 2000000, 200000, 1300000, 2600000, 260000)`,
      [list, endpoint],
    )
    await sql("UPDATE price_list SET status = 'PUBLISHED', published_by = $2::uuid, effective_from = now() WHERE id = $1::uuid", [list, staffId])
    await sql("INSERT INTO wallet (tenant_id, currency) VALUES ($1::uuid, 'USD'), ($2::uuid, 'USD')", [people.boss.tenantId, people.poor.tenantId])
    await sql(
      "INSERT INTO credit_grant (tenant_id, currency, amount_micros, reason, granted_by, idempotency_key) VALUES ($1::uuid, 'USD', 5000000, 'test', $2::uuid, 'g1')",
      [people.boss.tenantId, staffId],
    )
    await sql("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en','zh-CN'])", [people.boss.tenantId])
    await sql("INSERT INTO product (id, tenant_id, model_no, name_zh, slug) VALUES ($1, $2, 'FL-200', 'LED 投光灯', 'fl-200')", [PRODUCT, people.boss.tenantId])
    await sql(
      `INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin, status, confirmed_by, confirmed_at)
       VALUES ($1, 'COMPANY', 'beam_angle', '{"t":"text","text":"60 degrees"}', 'OWNER_INPUT', 'CONFIRMED', $2, now())`,
      [people.boss.tenantId, people.boss.userId],
    )
  }, 120_000)

  beforeEach(async () => {
    vi.stubEnv('AI_GATEWAY_API_KEY', 'x'.repeat(8))
    vi.stubEnv('AI_GATEWAY_BASE_URL', 'https://models.neutral-host.test/v1')
    vi.stubEnv('AI_GATEWAY_MODEL', 'neutral-text')
    vi.stubEnv('AI_GATEWAY_DATA_REGION', 'SG')
    promptTokens = 1000
    sent = []
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  const post = async (handler: typeof draftPost | typeof replyPost, params: Record<string, string>, body: unknown) => {
    who.session = people.boss
    const res = await handler(
      new Request('https://admin.test/api', {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { 'content-type': 'application/json', origin: 'https://admin.test' },
      }),
      { params: Promise.resolve(params) } as never,
    )
    return (await res.json()) as { confirm?: { amountMicros: string } }
  }
  const more = (confirmedMicros: string | undefined) => (confirmedMicros === undefined ? {} : { confirmedMicros })
  const paths = {
    'reply draft': (c?: string) =>
      post(replyPost, { inquiryId: INQUIRY }, { requestKey: crypto.randomUUID(), language: 'en', tone: 'DETAILED', uiLocale: 'en', ...more(c) }),
    'product copy': (c?: string) => post(draftPost, { productId: PRODUCT, locale: 'en' }, { locale: 'en', requestKey: crypto.randomUUID(), ...more(c) }),
    translation: (c?: string) => post(translatePost, { productId: PRODUCT, locale: 'zh-CN' }, { locale: 'zh-CN', requestKey: crypto.randomUUID(), ...more(c) }),
    'editor edit': async (c?: string) => {
      who.session = people.boss
      return (await aiProposeAction(toPuckData(demoHomePage('en')), 'Change the headline to LED', 'en', undefined, c)) as { confirm?: { amountMicros: string } }
    },
  }
  const threshold = (micros: number | null) =>
    sql('UPDATE wallet SET estimate_confirm_threshold_micros = $2 WHERE tenant_id = $1::uuid', [people.boss.tenantId, micros])
  const run = async (call: () => Promise<{ confirm?: { amountMicros: string } }>) => {
    const before = await balance()
    const calls = sent.length
    const result = await call()
    return { result, charged: before - (await balance()), calls: sent.length - calls }
  }

  it('prepares the records the four calls read', async () => {
    const [site] = await sql<{ id: string }>('SELECT id::text AS id FROM site WHERE tenant_id = $1::uuid', [people.boss.tenantId])
    await createHomeDraft(await who.getDb(), people.boss, site?.id ?? '', 'en', demoHomePage('en'))
    await sql(
      `INSERT INTO product_copy (tenant_id, product_id, locale, title, description, selling_points, applications, author_type, edited_by)
       VALUES ($1, $2, 'en', 'FL-200 LED floodlight', 'FL-200 has a beam angle of 60 degrees.', ARRAY['Power 50 W'], ARRAY['Warehouses'], 'USER', $3)`,
      [people.boss.tenantId, PRODUCT, people.boss.userId],
    )
    await sql(
      `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, message, idempotency_key, buyer_country)
       VALUES ($1, $2, 'WEB_FORM', 'Ann', 'Price of FL-200?', 'inquiry-key-0000-0009', 'DE')`,
      [INQUIRY, people.boss.tenantId],
    )
  })

  describe.each(Object.keys(paths) as (keyof typeof paths)[])('%s', (name) => {
    const call = (c?: string) => () => paths[name](c)

    it('charges the real price whatever the client sends when nothing had to be confirmed', async () => {
      await threshold(null)
      const plain = await run(call())
      expect(plain.calls, JSON.stringify(plain.result)).toBe(1)
      expect(plain.charged).toBeGreaterThan(1000)
      for (const value of ['0', '1', '100']) expect(await run(call(value)), value).toMatchObject({ calls: 1, charged: plain.charged })
      for (const value of ['-1', 'abc']) {
        const odd = await run(call(value))
        // refused outright, or ignored: never a cheaper call
        expect(odd.charged, value).toBe(odd.calls === 0 ? 0 : plain.charged)
      }
    })

    it('asks again for anything below its own estimate, and caps at the estimate', async () => {
      await threshold(1)
      for (const value of [undefined, '0', '1', '100', '-1', 'abc']) expect(await run(call(value)), String(value)).toMatchObject({ calls: 0, charged: 0 })
      const estimate = (await run(call())).result.confirm?.amountMicros ?? ''
      expect(Number(estimate)).toBeGreaterThan(1000)
      const real = await run(call(estimate))
      expect(real.calls).toBe(1)
      expect(real.charged).toBeGreaterThan(1000)
      expect(real.charged).toBeLessThanOrEqual(Number(estimate))
      // far more tokens than estimated: the server's estimate is the cap, however much the client offers
      promptTokens = 1_000_000
      const capped = await run(call('9'.repeat(12)))
      expect(capped.charged).toBeLessThanOrEqual(Number(capped.result.confirm?.amountMicros ?? estimate) + 2)
      expect(capped.charged).toBeGreaterThan(real.charged)
    })
  })
})
