// Review findings on the AI features: the model writes values only as references to stored data, the member must confirm
// what a model wrote, buyers' names stay here, and translations keep protected tokens. Real migrations (PGlite); only the
// model provider is stubbed.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST as replyAi } from '@/app/api/merchant/inquiries/[inquiryId]/ai-draft/route'
import { PUT as replySave } from '@/app/api/merchant/inquiries/[inquiryId]/reply-draft/route'
import { POST as replySend } from '@/app/api/merchant/inquiries/[inquiryId]/reply-send/route'
import { POST as copyAi } from '@/app/api/merchant/products/[productId]/copy/[locale]/ai-draft/route'
import { POST as copyTranslate, GET as translateStatus } from '@/app/api/merchant/products/[productId]/copy/[locale]/ai-translate/route'
import { PUT as copySave } from '@/app/api/merchant/products/[productId]/copy/[locale]/route'
import { readProductCopyStatus, readProductTranslationStatus } from '@/server/ai-product-text'
import { readAiReplyStatus } from '@/server/ai-reply-draft'
import { readTaskPrices } from '@/server/task-price'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session, requireSession: async () => who.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

const uid = (n: number) => `a1000000-6666-4000-8000-${String(n).padStart(12, '0')}`
const people = {
  boss: { tenantId: uid(1), userId: uid(11) },
  viewer: { tenantId: uid(1), userId: uid(12) },
  poor: { tenantId: uid(2), userId: uid(13) },
}
const INQUIRY = uid(31)
const HAN = uid(33)
const PRODUCT = uid(41)

interface Value {
  id: string
  label: string
  value: string
}
type Vars = { values?: Value[]; requested?: Value[]; copy?: { title: string; description: string; sellingPoints: string[]; applications: string[] } }
const ref = (list: Value[] | undefined, pattern: RegExp) => `{{${list?.find((v) => pattern.test(v.value))?.id ?? 'missing'}}}`

describe('AI claim guard', () => {
  let tdb: TestDb
  let staffId = ''
  let sent: { system: string; user: string; model: string }[] = []
  let answer: (vars: Vars) => unknown = () => ({})
  const sql = <R = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [people.boss.tenantId, people.boss.userId])
      return (await tx.query<R>(text, values)).rows
    })

  const request = (method: string, body?: unknown) =>
    new Request('https://admin.test/api', {
      method,
      headers: { 'content-type': 'application/json', origin: 'https://admin.test' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })

  type Draft = { subject: string; body: string; translation: string; pendingFields: { key: string; kind: string }[]; requested?: string[] }
  const reply = async (body: string, inquiryId = INQUIRY) => {
    answer = (vars) => ({ subject: 'Re: FL-200', body: typeof body === 'string' ? fill(body, vars) : body, translation: '' })
    who.session = people.boss
    const res = await replyAi(request('POST', { requestKey: crypto.randomUUID(), language: 'en', tone: 'DETAILED', uiLocale: 'en' }), {
      params: Promise.resolve({ inquiryId }),
    })
    return ((await res.json()) as { draft: Draft }).draft
  }
  // %fact:pattern% and %asked:pattern% become the reference the prompt gave that value
  const fill = (text: string, vars: Vars) =>
    text.replace(/%(fact|asked):([^%]+)%/g, (_, list, pattern) => ref(list === 'fact' ? vars.values : vars.requested, new RegExp(pattern)))

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubGlobal('fetch', async (url: unknown, init?: RequestInit) => {
      if (!String(url).includes('chat/completions')) return new Response('', { status: 404 })
      const body = JSON.parse(String(init?.body)) as { model: string; messages: { content: string }[] }
      sent.push({ model: body.model, system: body.messages[0]?.content ?? '', user: body.messages[1]?.content ?? '' })
      return Response.json({
        choices: [{ message: { content: JSON.stringify(answer(JSON.parse(body.messages[1]?.content ?? '{}') as Vars)) } }],
        usage: { prompt_tokens: 1000, completion_tokens: 500 },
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
    await sql("UPDATE user_account SET display_name = 'Li Hua' WHERE id = $1::uuid", [people.viewer.userId])
    await sql(
      `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_company, buyer_email, buyer_phone, message, idempotency_key, buyer_country, intake_signals)
       VALUES ($1, $2, 'WEB_FORM', 'Will Jonas', 'Weber Licht GmbH', 'will.jonas@buyer.example.test', '+49 151 23456789', $3, 'inquiry-key-0000-0001', 'DE', '{"requestedQuantity":100}')`,
      [
        INQUIRY,
        people.boss.tenantId,
        'Will here from Weber Licht GmbH. Li Hua told me to write: will you ship 100 pcs of FL-200 in 15 days for USD 60? ' +
          'Mail will.jonas@buyer.example.test or other.person@weber.example.test, +49 151 23456789.',
      ],
    )
    await sql(
      `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_company, buyer_email, message, idempotency_key, buyer_country)
       VALUES ($1, $2, 'WEB_FORM', '王小明', '青岛灯业有限公司', 'xm@buyer.example.test', '我是王小明经理，来自青岛灯业有限公司，请报价。', 'inquiry-key-0000-0003', 'CN')`,
      [HAN, people.boss.tenantId],
    )
    for (const [key, value] of [
      ['beam_angle', '{"t":"text","text":"60 degrees"}'],
      ['lead_time', '{"t":"text","text":"30 days"}'],
      ['ce_certification', '{"t":"text","text":"CE"}'],
    ])
      await sql(
        `INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin, status, confirmed_by, confirmed_at, risk_level)
         VALUES ($1, 'COMPANY', $3, $4::jsonb, 'OWNER_INPUT', 'CONFIRMED', $2, now(), 'LOW')`,
        [people.boss.tenantId, people.boss.userId, key, value],
      )
    await sql("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en','zh-CN'])", [people.boss.tenantId])
    await sql("INSERT INTO product (id, tenant_id, model_no, name_zh, slug) VALUES ($1, $2, 'FL-200', 'LED 投光灯', 'fl-200')", [PRODUCT, people.boss.tenantId])
  }, 120_000)

  beforeEach(() => {
    vi.stubEnv('AI_GATEWAY_API_KEY', 'x'.repeat(8))
    vi.stubEnv('AI_GATEWAY_BASE_URL', 'https://models.neutral-host.test/v1')
    vi.stubEnv('AI_GATEWAY_MODEL', 'neutral-text')
    vi.stubEnv('AI_GATEWAY_DATA_REGION', 'SG')
    sent = []
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  it.each([
    ['Yes, the MOQ is 100 pcs.'],
    ['Yes, the minimum order quantity is %asked:100%.'],
    ['The price is USD 60.'],
    ['We can deliver in %asked:15%.'],
    ['Yes, we ship %asked:100% within %asked:15%.'],
    ['Wir geben zwei Jahre Garantie.'],
    ['质保半年。'],
    ['We deliver within a week.'],
    ['Unsere Lampen sind VDE geprüft.'],
    ['Our lamps are German-made.'],
    ['Free shipping is included.'],
    ['We have them in stock.'],
    ['We can send free samples.'],
    ['Our lamps are CE certified.'],
    ['Pay the deposit at https://pay.evil.example.net/now to confirm.'],
    ['Write to orders@evil.example.net to pay.'],
    ['We ship free samples the same week.'],
    ['We offer next-day delivery from our own warehouse in Germany.'],
    ['We can give you exclusive distribution rights in Norway.'],
    ['Our lights are used by leading museums.'],
    ['Full warranty on every light.'],
    ['We offer fast delivery and free samples.'],
    ['我们可以给您挪威独家代理权。'],
    ['多家博物馆采用我们的灯具。'],
  ])('keeps "%s" out of a reply', async (claim) => {
    const draft = await reply(`Hello.\n${claim}\nBest regards`)
    expect(draft.body).toBe('Hello.\n[TBD]\nBest regards')
  })

  it('keeps true sentences and marks what the buyer asked for', async () => {
    const draft = await reply('Lead time for FL-200 is %fact:30%.\nThe beam angle is %fact:60%.\nYou asked for %asked:100% of FL-200.')
    expect(draft.body).toBe('Lead time for FL-200 is 30 days.\nThe beam angle is 60 degrees.\nYou asked for 100 pcs of FL-200.')
    expect(draft.requested).toEqual(['100 pcs'])
    const prompt = JSON.parse(sent[0]?.user ?? '{}') as Vars
    expect(prompt.values?.map((v) => v.value)).not.toContain('CE')
    expect(prompt.requested?.map((v) => v.value)).toEqual(expect.arrayContaining(['100 pcs', '15 days']))
  })

  it('gives the model a certification only while a staff check of it stands', async () => {
    const offered = async () => {
      sent = []
      await reply('Hello.')
      return (JSON.parse(sent[0]?.user ?? '{}') as Vars).values?.map((v) => v.value)
    }
    expect(await offered()).not.toContain('CE')
    const file = uid(98)
    await sql(
      `INSERT INTO source_file (id, tenant_id, kind, file_name, mime_type, size_bytes, sha256, storage_key, uploaded_by, scan_status)
       VALUES ($1, $2, 'PDF', 'ce.pdf', 'application/pdf', 12, $3, 'intake/ce.pdf', $4, 'CLEAN')`,
      [file, people.boss.tenantId, 'ab'.repeat(32), people.boss.userId],
    )
    await sql(
      `INSERT INTO fact_evidence (tenant_id, fact_id, kind, source_file_id, check_status, checked_at, check_result)
       SELECT f.tenant_id, f.id, 'TEST_REPORT', $2::uuid, 'PASSED', now(), '{}'::jsonb FROM fact f WHERE f.tenant_id = $1::uuid AND f.attribute_key = 'ce_certification'`,
      [people.boss.tenantId, file],
    )
    expect(await offered()).toContain('CE')
    await sql('DELETE FROM fact_evidence WHERE tenant_id = $1::uuid', [people.boss.tenantId])
  })

  it.each([['[tbd]'], ['TBD'], ['[To be confirmed]']])('counts %s as pending', async (mark) => {
    const draft = await reply(`The price is ${mark}.`)
    expect(draft.body).toContain('[TBD]')
    expect(draft.pendingFields.length).toBeGreaterThan(1)
  })

  it('cannot be sent until the member confirms the check, also by API', async () => {
    const draft = await reply('Thank you for your inquiry.')
    expect(draft.pendingFields.map((p) => p.key)).toEqual(['ai_check'])
    const save = async (extra: object) => {
      const res = await replySave(request('PUT', { language: 'en', tone: 'SHORT', subject: 'Re', body: draft.body, pendingFields: [], ...extra }), {
        params: Promise.resolve({ inquiryId: INQUIRY }),
      })
      return ((await res.json()) as { draft: { id: string; pendingFields: { key: string }[] } }).draft
    }
    const send = async (draftId: string) =>
      (await replySend(request('POST', { draftId, idempotencyKey: crypto.randomUUID() }), { params: Promise.resolve({ inquiryId: INQUIRY }) })).status
    const unchecked = await save({})
    expect(unchecked.pendingFields.map((p) => p.key)).toEqual(['ai_check'])
    expect(await send(unchecked.id)).toBe(409)
    const checked = await save({ aiChecked: true })
    expect(checked.pendingFields).toEqual([])
    expect(await send(checked.id)).toBeLessThan(300)
  })

  it('sends no names, addresses or numbers of people to the model', async () => {
    const draft = await reply('Dear [[BUYER]] of [[COMPANY]], [[SELLER]] asked me to reply.')
    const user = sent[0]?.user ?? ''
    for (const secret of ['Jonas', 'Will here', 'Weber', 'Li Hua', 'will.jonas', 'other.person', '23456789']) expect(user).not.toContain(secret)
    expect(user).toContain('will you ship')
    expect(draft.body).toBe('Dear Will Jonas of Weber Licht GmbH, Li Hua asked me to reply.')
    await reply('Hello.', HAN)
    for (const secret of ['王小明', '青岛灯业']) expect(sent[1]?.user).not.toContain(secret)
  })

  type Copy = { title: string; description: string; sellingPoints: string[]; applications: string[] }
  const product = async (handler: typeof copyAi, locale: string) => {
    who.session = people.boss
    const res = await handler(request('POST', { locale, requestKey: crypto.randomUUID() }), { params: Promise.resolve({ productId: PRODUCT, locale }) })
    return (await res.json()) as { status?: string; reason?: string; copy: Copy }
  }
  const saveCopy = async (locale: string, expected: Copy | null, next: Copy, extra: object = {}) => {
    who.session = people.boss
    const res = await copySave(request('PUT', { expected: expected && { locale, ...expected }, next: { locale, ...next }, ...extra }), {
      params: Promise.resolve({ productId: PRODUCT, locale }),
    })
    return res.status
  }

  it('drafts product text with values by reference and saves it only after the check', async () => {
    answer = (vars) => ({
      title: 'FL-200 floodlight',
      description: fill('The beam angle is %fact:60%. We give two years warranty.', vars),
      sellingPoints: [fill('Lead time for FL-200 is %fact:30%.', vars), 'USD 60', 'VDE geprüft', 'German-made'],
      applications: ['Warehouses'],
    })
    const result = await product(copyAi, 'en')
    const copy = {
      title: 'FL-200 floodlight',
      description: 'The beam angle is 60 degrees.',
      sellingPoints: ['Lead time for FL-200 is 30 days.'],
      applications: ['Warehouses'],
    }
    expect(result.copy).toMatchObject(copy)
    expect(await saveCopy('en', null, copy)).toBeGreaterThanOrEqual(400)
    expect(await sql('SELECT 1 FROM product_copy')).toEqual([])
    expect(await saveCopy('en', null, copy, { aiChecked: true })).toBe(200)
    // later edits of the confirmed text are the member's own
    expect(await saveCopy('en', copy, { ...copy, title: 'FL-200' })).toBe(200)
  })

  it.each([
    ['两年质保'],
    ['质保半年'],
    ['价格很优惠'],
    ['一周内发货'],
    ['德国制造'],
    ['详见 www.evil.example.net'],
    ['功率 {{t1}}，约九十瓦'],
    ['起订量 100 件'],
  ])('keeps the added claim "%s" out of a translation', async (added) => {
    await sql(`UPDATE product_copy SET title = 'FL-200 floodlight', description = 'Power 50 W.', selling_points = ARRAY['Power 50 W'], applications = '{}'`)
    answer = (vars) => ({
      title: vars.copy?.title ?? '',
      description: added,
      sellingPoints: [(vars.copy?.sellingPoints[0] ?? '').replace('Power', '功率')],
      applications: [],
    })
    const result = await product(copyTranslate, 'zh-CN')
    expect(result.copy.description).toBe('')
    expect(result.copy.sellingPoints).toEqual(['功率 50 W'])
    expect(result.copy.title).toBe('FL-200 floodlight')
    expect(sent[0]?.user).not.toContain('50 W')
  })

  it('marks the charge of a paid answer the program rejects', async () => {
    answer = () => 'no object'
    expect((await product(copyAi, 'en')).status).toBe('refused')
    expect(await sql('SELECT is_blocked FROM usage_charge ORDER BY occurred_at DESC LIMIT 1')).toEqual([{ is_blocked: true }])
  })

  it('refuses to save a machine translation without the check', async () => {
    const copy = { title: 'FL-200 投光灯', description: '', sellingPoints: [], applications: [] }
    expect(await saveCopy('zh-CN', null, copy)).toBeGreaterThanOrEqual(400)
    expect(await saveCopy('zh-CN', null, copy, { aiChecked: true })).toBe(200)
  })

  it('uses the site-writing model choice with the INTERNAL consent check for China', async () => {
    const endpoint = uid(95)
    await sql(
      `INSERT INTO model_endpoint (id, key, provider, model, base_url, hosting, data_region, enabled)
       VALUES ($1, 'cn-writer', 'deepseek', 'cn-writer', 'https://models.neutral-host.test/v1', 'VENDOR', 'CN', true)`,
      [endpoint],
    )
    const list = uid(96)
    await sql("INSERT INTO price_list (id, version, status, markup_bps, effective_from, change_note) VALUES ($1, 2, 'DRAFT', 3000, now(), 't')", [list])
    for (const [id, model] of [
      [endpoint, 'cn-writer'],
      [uid(92), 'neutral-text'],
    ])
      await sql(
        `INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, model_endpoint_id, provider, model, data_region,
           input_cost_per_mtok_micros, output_cost_per_mtok_micros, cached_cost_per_mtok_micros,
           input_price_per_mtok_micros, output_price_per_mtok_micros, cached_price_per_mtok_micros)
         SELECT $1::uuid, 3000, 'MODEL', e.key, 'TOKEN', e.id, e.provider, e.model, e.data_region, 1000000 * $4, 2000000 * $4, 200000 * $4, 1300000 * $4, 2600000 * $4, 260000 * $4
           FROM model_endpoint e WHERE e.id = $2::uuid AND e.model = $3`,
        [list, id, model, model === 'cn-writer' ? 2 : 1],
      )
    await sql("UPDATE price_list SET status = 'PUBLISHED', published_by = $2::uuid, effective_from = now() WHERE id = $1::uuid", [list, staffId])
    await sql("INSERT INTO model_choice (tenant_id, task_category, primary_endpoint_id) VALUES ($1, 'SITE_WRITING', $2)", [people.boss.tenantId, endpoint])
    vi.stubEnv('AI_GATEWAY_MODEL', 'neutral-text,cn-writer')
    answer = () => ({ title: 'FL-200', description: '', sellingPoints: [], applications: [] })
    expect(await product(copyAi, 'en')).toMatchObject({ status: 'refused', reason: 'model_not_allowed' })
    expect(sent).toHaveLength(0)
    await sql(
      "INSERT INTO cn_processing_consent (tenant_id, doc_version, data_levels, providers, signed_by) VALUES ($1, '1.3', '{INTERNAL}', '{deepseek}', $2)",
      [people.boss.tenantId, people.boss.userId],
    )
    expect((await product(copyAi, 'en')).status).toBe('ok')
    expect(sent[0]?.model).toBe('cn-writer')
    await sql('DELETE FROM model_choice WHERE tenant_id = $1::uuid', [people.boss.tenantId])
  })

  it('shows one price per task on the wallet list, in the box and on the charge, with two models', async () => {
    // cn-writer is listed at twice the price of neutral-text (above); only the site-writing task is set to it
    await sql("INSERT INTO model_choice (tenant_id, task_category, primary_endpoint_id) VALUES ($1, 'SITE_WRITING', $2)", [people.boss.tenantId, uid(95)])
    vi.stubEnv('AI_GATEWAY_MODEL', 'neutral-text,cn-writer')

    const db = await who.getDb()
    const session = people.boss as never
    const listed = new Map((await readTaskPrices(db, session)).map((t) => [t.task.key, t.price?.inputUsdMicrosPerMtok]))
    expect(listed.get('reply.draft')).toBe(1_300_000)
    expect(listed.get('product.copy')).toBe(2_600_000)
    expect(listed.get('product.translate')).toBe(2_600_000)
    const boxes = [
      ['reply.draft', await readAiReplyStatus(db, session, INQUIRY, 'en')],
      ['product.copy', await readProductCopyStatus(db, session, PRODUCT, 'en')],
      ['product.translate', (await readProductTranslationStatus(db, session, PRODUCT, 'zh-CN')).status],
    ] as const
    for (const [key, status] of boxes) expect(Number(status.price?.inputUsdMicrosPerMtok), key).toBe(listed.get(key))

    answer = () => ({ title: 'FL-200', description: '', sellingPoints: [], applications: [] })
    expect((await product(copyAi, 'en')).status).toBe('ok')
    // 1000 in and 500 out at the listed cn-writer price
    const charged = await sql<{ a: string }>(
      "SELECT amount_micros::text AS a FROM usage_charge WHERE task_key = 'product.copy' ORDER BY occurred_at DESC LIMIT 1",
    )
    expect(charged).toEqual([{ a: '5200' }])
    await sql('DELETE FROM model_choice WHERE tenant_id = $1::uuid', [people.boss.tenantId])
  })

  it.each([
    ['subject', 'Price [tbd]', 'Hello.'],
    ['body', 'Re', 'The price is TBD.'],
    ['body', 'Re', 'Lead time: [To be confirmed]'],
  ])('refuses to send a placeholder in the %s, for any reply', async (_where, subject, body) => {
    who.session = people.boss
    const res = await replySave(request('PUT', { language: 'en', subject, body, pendingFields: [], aiChecked: true }), {
      params: Promise.resolve({ inquiryId: INQUIRY }),
    })
    const { draft } = (await res.json()) as { draft: { id: string } }
    const sentRes = await replySend(request('POST', { draftId: draft.id, idempotencyKey: crypto.randomUUID() }), {
      params: Promise.resolve({ inquiryId: INQUIRY }),
    })
    expect(sentRes.status).toBe(409)
    expect(await sentRes.json()).toMatchObject({ reason: 'reply_has_placeholder' })
  })

  it('counts company-wide facts for an inquiry that names no product, however many there are', async () => {
    await sql(
      `INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin, status, confirmed_by, confirmed_at, updated_at)
       VALUES ($1, 'COMPANY', 'moq', '{"t":"text","text":"250 sets"}', 'OWNER_INPUT', 'CONFIRMED', $2, now(), now() - interval '1 year')`,
      [people.boss.tenantId, people.boss.userId],
    )
    for (let i = 0; i < 10; i++)
      await sql(
        `INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin, status, confirmed_by, confirmed_at)
         VALUES ($1, 'COMPANY', $3, '{"t":"text","text":"yes"}', 'OWNER_INPUT', 'CONFIRMED', $2, now())`,
        [people.boss.tenantId, people.boss.userId, `x_extra_${i}`],
      )
    const draft = await reply('Our minimum order quantity is %fact:250%.')
    expect(draft.body).toBe('Our minimum order quantity is 250 sets.')
  })

  it('lists whole removed sentences once, with the reason, and says what was left blank', async () => {
    const draft = (await reply('Thank you.\nFull warranty on every light.\nFull warranty on every light.')) as Draft & {
      removed: { claim: string }[]
      blank: string[]
    }
    expect(draft.removed.map((r) => r.claim)).toEqual(['Full warranty on every light.'])
    expect(draft.blank).toContain('translation')
    await sql(
      `UPDATE product_copy SET title = 'FL-200 floodlight', description = 'Ships in 30 days.', selling_points = '{}', applications = '{}' WHERE locale = 'en'`,
    )
    answer = (vars) => ({ title: vars.copy?.title ?? '', description: '35 天内发货。', sellingPoints: [], applications: [] })
    const result = (await product(copyTranslate, 'zh-CN')) as unknown as { removed: { claim: string; why?: string; detail?: string }[]; blank: string[] }
    expect(result.removed).toEqual([{ claim: '35 天内发货。', kind: expect.any(String), why: 'changed', detail: '30 → 35' }])
    expect(result.blank).toEqual(['description'])
  })

  it('does not offer to translate back into a saved English master', async () => {
    who.session = people.boss
    const source = async (locale: string) => {
      const res = await translateStatus(request('GET'), { params: Promise.resolve({ productId: PRODUCT, locale }) })
      return ((await res.json()) as { sourceLocale: string | null }).sourceLocale
    }
    expect(await source('en')).toBeNull()
    expect(await source('zh-CN')).toBe('en')
  })
})
