// AI product copy draft (B4-07, B2-13) and translation (C5-03): charged once on the shared metered path, only traceable
// claims reach the boxes, nothing is saved. Real migrations (PGlite); only the model provider is stubbed.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET as draftGet, POST as draftPost } from '@/app/api/merchant/products/[productId]/copy/[locale]/ai-draft/route'
import { GET as translateGet, POST as translatePost } from '@/app/api/merchant/products/[productId]/copy/[locale]/ai-translate/route'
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

describe('AI product copy and translation', () => {
  let tdb: TestDb
  let staffId = ''
  let sent: string[] = []
  let answer: () => Response = () => reply(honest)
  const reply = (content: unknown) =>
    Response.json({
      choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) } }],
      usage: { prompt_tokens: 1000, completion_tokens: 500 },
    })
  const sql = <R = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [people.boss.tenantId, people.boss.userId])
      return (await tx.query<R>(text, values)).rows
    })
  const balance = async () =>
    Number((await sql<{ b: string }>('SELECT available_micros::text AS b FROM balance_gate WHERE tenant_id = $1::uuid', [people.boss.tenantId]))[0]?.b ?? 0)
  const copies = () => sql('SELECT locale, title FROM product_copy ORDER BY locale')

  type Body = {
    status?: string
    reason?: string
    sourceLocale?: string | null
    copy: { title: string; description: string; sellingPoints: string[]; applications: string[] }
    removed: { claim: string }[]
    notes: string[]
  }
  const call = async (
    handler: (r: Request, c: { params: Promise<{ productId: string; locale: string }> }) => Promise<Response>,
    name: keyof typeof people,
    locale: string,
    body?: unknown,
  ) => {
    who.session = people[name]
    const res = await handler(
      new Request('https://admin.test/api', {
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
        headers: { 'content-type': 'application/json', origin: 'https://admin.test' },
      }),
      { params: Promise.resolve({ productId: PRODUCT, locale }) },
    )
    return { http: res.status, ...((await res.json()) as Body) }
  }
  const draft = (name: keyof typeof people, locale = 'en', requestKey: string = crypto.randomUUID()) => call(draftPost, name, locale, { locale, requestKey })
  const translate = (name: keyof typeof people, locale = 'zh-CN', requestKey: string = crypto.randomUUID()) =>
    call(translatePost, name, locale, { locale, requestKey })

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubGlobal('fetch', async (_url: unknown, init?: RequestInit) => {
      sent.push(String(init?.body))
      const response = answer()
      const vars = JSON.parse((JSON.parse(String(init?.body)) as { messages: { content: string }[] }).messages[1]?.content ?? '{}') as {
        values?: { id: string; value: string }[]
        requested?: { id: string; value: string }[]
      }
      const id = (list: { id: string; value: string }[] | undefined, value: string) => `{{${list?.find((v) => v.value === value)?.id ?? 'missing'}}}`
      return new Response((await response.text()).replaceAll('%angle%', id(vars.values, '60 degrees')).replaceAll('%asked%', id(vars.requested, '500 pcs')), {
        status: response.status,
        headers: response.headers,
      })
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

  beforeEach(() => {
    vi.stubEnv('AI_GATEWAY_API_KEY', 'x'.repeat(8))
    vi.stubEnv('AI_GATEWAY_BASE_URL', 'https://models.neutral-host.test/v1')
    vi.stubEnv('AI_GATEWAY_MODEL', 'neutral-text')
    vi.stubEnv('AI_GATEWAY_DATA_REGION', 'SG')
    sent = []
    answer = () => reply(honest)
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  it('drafts from the product and facts, takes out unproven claims, charges once and saves nothing', async () => {
    const before = await balance()
    const key = crypto.randomUUID()
    const results = await Promise.all([draft('boss', 'en', key), draft('boss', 'en', key)])
    expect(results.map((r) => r.status).sort()).toEqual(['ok', 'refused'])
    const result = results.find((r) => r.status === 'ok') as Body
    expect(result.copy.title).toBe('FL-200 LED floodlight')
    expect(result.copy.sellingPoints).toEqual(['60 degrees beam angle'])
    expect(result.removed.map((r) => r.claim).join(' ')).toMatch(/CE/)
    expect(result.removed.map((r) => r.claim).join(' ')).toMatch(/warranty/)
    expect(await copies()).toEqual([])
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain('LED 投光灯')
    expect(await balance()).toBe(before - 2600)
    expect(await sql('SELECT task_key, user_id::text AS u FROM usage_charge')).toEqual([{ task_key: 'product.copy', u: people.boss.userId }])
  })

  it('has nothing to translate before a source text is saved', async () => {
    expect((await call(translateGet, 'boss', 'zh-CN')).sourceLocale).toBeNull()
    expect((await translate('boss')).http).toBeGreaterThanOrEqual(400)
    expect(sent).toHaveLength(0)
  })

  it('translates the saved English, keeps terms, and drops a segment whose figure changed', async () => {
    await sql(
      `INSERT INTO product_copy (tenant_id, product_id, locale, title, description, selling_points, applications, author_type, edited_by)
       VALUES ($1, $2, 'en', 'FL-200 LED floodlight', 'FL-200 has a beam angle of 60 degrees.', ARRAY['Power 50 W'], ARRAY['Warehouses'], 'USER', $3)`,
      [people.boss.tenantId, PRODUCT, people.boss.userId],
    )
    await sql("INSERT INTO glossary_term (tenant_id, source_locale, source_term, locale, target) VALUES ($1, 'en', 'floodlight', 'zh-CN', '泛光灯')", [
      people.boss.tenantId,
    ])
    await sql(
      `INSERT INTO translation_memory (tenant_id, source_locale, target_locale, source_text, target_text, confirmed_by)
       VALUES ($1, 'en', 'zh-CN', 'Warehouses', '仓储库房', $2)`,
      [people.boss.tenantId, people.boss.userId],
    )
    expect((await call(translateGet, 'boss', 'zh-CN')).sourceLocale).toBe('en')
    // the site has no Traditional Chinese
    expect((await call(translateGet, 'boss', 'zh-TW')).sourceLocale).toBeNull()

    const before = await balance()
    answer = () => reply(translated)
    const result = await translate('boss')
    expect(result.status).toBe('ok')
    expect(result.copy.title).toBe('FL-200 LED 投光灯')
    expect(result.copy.sellingPoints).toEqual([])
    expect(result.removed.length).toBeGreaterThan(0)
    expect(result.copy.applications).toEqual(['仓储库房'])
    expect(result.notes.join()).toContain('泛光灯')
    expect(sent[0]).toContain('泛光灯')
    expect(await copies()).toEqual([{ locale: 'en', title: 'FL-200 LED floodlight' }])
    expect(await balance()).toBe(before - 2600)
  })

  it('rejects a title that changes a figure, a wrong shape and a failed call', async () => {
    const before = await balance()
    answer = () => reply({ ...translated, title: 'FL-300 投光灯' })
    expect(await translate('boss')).toMatchObject({ status: 'refused', reason: 'output_rejected' })
    answer = () => reply('not json')
    expect(await draft('boss')).toMatchObject({ status: 'refused', reason: 'output_rejected' })
    expect(await balance()).toBe(before - 5200)
    answer = () => new Response('no', { status: 500 })
    expect(await draft('boss')).toMatchObject({ status: 'refused', reason: 'gateway_error' })
    expect(await balance()).toBe(before - 5200)
    expect(await sql("SELECT 1 FROM hold WHERE status = 'ACTIVE'")).toEqual([])
  })

  it('charges no more than the figure shown when the saved text has grown since the screen loaded', async () => {
    const shown = async (get: typeof draftGet, locale: string) =>
      ((await call(get, 'boss', locale)).status as unknown as { upTo: { amountMicros: string } }).upTo.amountMicros
    const drafting = await shown(draftGet, 'en')
    const translating = await shown(translateGet, 'zh-CN')
    const before = await balance()
    await sql("UPDATE product_copy SET description = $1 WHERE locale = 'en'", ['Built for warehouses. '.repeat(400)])
    for (const [post, locale, stated] of [
      [draftPost, 'en', drafting],
      [translatePost, 'zh-CN', translating],
    ] as const) {
      const refused = await call(post, 'boss', locale, { locale, requestKey: crypto.randomUUID(), statedMicros: stated })
      expect(refused).toMatchObject({ status: 'refused', reason: 'estimate_raised' })
      expect(BigInt((refused as unknown as { confirm: { amountMicros: string } }).confirm.amountMicros)).toBeGreaterThan(BigInt(stated))
    }
    expect(sent).toHaveLength(0)
    expect(await balance()).toBe(before)
    answer = () => reply(honest)
    const now = await shown(draftGet, 'en')
    expect(await call(draftPost, 'boss', 'en', { locale: 'en', requestKey: crypto.randomUUID(), statedMicros: now })).toMatchObject({ status: 'ok' })
  })

  it('calls nothing for a viewer, another workspace, no price or no model', async () => {
    const before = await balance()
    expect((await draft('viewer')).http).toBe(403)
    expect((await translate('viewer')).http).toBe(403)
    expect((await draft('poor')).http).toBe(404)
    expect((await translate('poor')).http).toBe(404)
    vi.stubEnv('AI_GATEWAY_MODEL', 'unlisted-model')
    expect((await draft('boss')).reason).toBe('price_unavailable')
    vi.stubEnv('AI_GATEWAY_API_KEY', '')
    expect(await draft('boss')).toMatchObject({ http: 503, reason: 'model_unconfigured' })
    expect((await translate('boss')).reason).toBe('no_credentials')
    expect(await call(draftGet, 'boss', 'en')).toMatchObject({ status: { state: 'no_model' } })
    expect(sent).toHaveLength(0)
    expect(await balance()).toBe(before)
  })
})
