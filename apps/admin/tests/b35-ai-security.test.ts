// Second security review of the AI texts: the tick survives other sends and restores, the model gets no contact or bank data,
// no unchecked certificate and no cost, and a reference translation that may hide something says so. Real routes, PGlite.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from '@/app/api/merchant/inquiries/[inquiryId]/ai-draft/route'
import { PUT as SAVE } from '@/app/api/merchant/inquiries/[inquiryId]/reply-draft/route'
import { POST as SEND } from '@/app/api/merchant/inquiries/[inquiryId]/reply-send/route'
import { PUT as COPY } from '@/app/api/merchant/products/[productId]/copy/[locale]/route'
import { POST as RESTORE } from '@/app/api/merchant/products/[productId]/revisions/route'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session, requireSession: async () => who.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

const uid = (n: number) => `a1000000-3535-4000-8000-${String(n).padStart(12, '0')}`
const people = {
  boss: { tenantId: uid(1), userId: uid(11) },
  viewer: { tenantId: uid(1), userId: uid(12) },
  poor: { tenantId: uid(2), userId: uid(13) },
}
const INQUIRY = uid(31)

const honest = {
  subject: 'Re: your inquiry about FL-200',
  body: 'Dear [[BUYER]],\n\nYou asked about %asked% of FL-200. The beam angle is %angle%. The unit price is [TBD].\n\nBest regards,\nAcme',
  translation: '您好 [[BUYER]]：感谢询问 500 件 FL-200。光束角 60 度。单价待定 [TBD]。',
}

describe('AI texts, second security review', () => {
  let tdb: TestDb
  const staffId = ''
  const sent: string[] = []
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
  const request = (body: unknown, method = 'POST') => {
    who.session = people.boss
    const r = new Request('https://admin.test/api', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    r.headers.set('origin', 'https://admin.test')
    return r
  }
  const save = async (inquiryId: string, over: Record<string, unknown> = {}) => {
    const res = await SAVE(request({ language: 'en', subject: 'S', body: 'B', pendingFields: [], ...over }, 'PUT'), {
      params: Promise.resolve({ inquiryId }),
    })
    const json = (await res.json()) as { draft: { id: string; pendingFields: { key: string }[] } }
    expect(res.status, JSON.stringify(json)).toBe(200)
    return json
  }
  const sendDraft = async (inquiryId: string, draftId: string) =>
    (await SEND(request({ draftId, idempotencyKey: `b35-${crypto.randomUUID()}` }), { params: Promise.resolve({ inquiryId }) })).status
  const inquiry = async (n: number, message: string, company: string | null = null) => {
    await sql(
      `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_company, buyer_email, message, idempotency_key, buyer_country)
       VALUES ($1, $2, 'WEB_FORM', 'Peter Klein', $3, 'peter@buyer.example.test', $4, $5, 'DE')`,
      [uid(n), people.boss.tenantId, company, message, `b35-inquiry-key-${n}`],
    )
    return uid(n)
  }
  const fact = (key: string, text: string) =>
    sql(
      `INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin, status, confirmed_by, confirmed_at)
       VALUES ($1, 'COMPANY', $2, $3::jsonb, 'OWNER_INPUT', 'CONFIRMED', $4, now())`,
      [people.boss.tenantId, key, JSON.stringify({ t: 'text', text }), people.boss.userId],
    )
  const draftWith = async (inquiryId: string, content: Record<string, string>) => {
    answer = () => reply({ ...honest, ...content })
    who.session = people.boss
    const res = await POST(request({ requestKey: crypto.randomUUID(), language: 'en', tone: 'DETAILED', uiLocale: 'zh-CN' }), {
      params: Promise.resolve({ inquiryId }),
    })
    return (await res.json()) as {
      status: string
      draft: { subject: string; body: string; translation: string; translationDoubt: boolean; confirmed: string[]; requested: string[] }
    }
  }
  const sentValues = () => {
    const vars = JSON.parse((JSON.parse(sent.at(-1) ?? '{}') as { messages: { content: string }[] }).messages[1]?.content ?? '{}') as {
      buyer_message: string
      values: { value: string }[]
      requested: { value: string }[]
    }
    return vars
  }

  it('keeps the tick when another reply of the inquiry went out between the draft and the save', async () => {
    const id = await inquiry(41, 'Hello')
    await draftWith(id, {})
    const other = await save(id, { body: 'A reply a colleague typed', aiChecked: true })
    expect(await sendDraft(id, other.draft.id)).toBe(200)
    const saved = await save(id, { body: 'The model text', pendingFields: [{ key: 'ai_check', kind: 'OTHER', label: 'x' }] })
    expect(saved.draft.pendingFields.map((f) => f.key)).toEqual(['ai_check'])
    expect(await sendDraft(id, saved.draft.id)).toBe(409)
    // leaving the item out of a later save does not say it was checked either
    const again = await save(id, { body: 'The model text, edited' })
    expect(again.draft.pendingFields.map((f) => f.key)).toEqual(['ai_check'])
    const ticked = await save(id, { body: 'The model text, edited', aiChecked: true })
    expect(await sendDraft(id, ticked.draft.id)).toBe(200)
  })

  it('sends the model no bank, card, phone, disguised address or company spelling, and only trade figures as requested', async () => {
    const message =
      'Peter from Weber-Licht. IBAN DE89 3704 0044 0532 0130 00, card 4111 1111 1111 1111, tel 0151.234.56789, ' +
      'write peter (at) klein.example, ref 887766. We need 500 pcs, 10 W, budget USD 3000, by 2027-03-01, size 600 mm.'
    const id = await inquiry(42, message, 'Weber Licht GmbH')
    await draftWith(id, {})
    const wire = JSON.stringify(sentValues())
    for (const secret of ['3704', '0130', '4111', '234.56789', 'klein.example', 'Weber', 'Licht', '887766"'])
      expect(wire.replace(/887766(?!")/g, ''), secret).not.toContain(secret)
    expect(sentValues().requested.map((r) => r.value)).toEqual(expect.arrayContaining(['500 pcs', '10 W', 'USD 3000', '2027-03-01', '600 mm']))
    expect(
      sentValues()
        .requested.map((r) => r.value)
        .join(),
    ).not.toContain('887766')
  })

  it('takes neither an unchecked scheme named in a fact nor a cost to the model', async () => {
    await fact('x_fabric', 'OEKO-TEX cotton')
    await fact('x_wood', 'FSC wood')
    await fact('x_food', 'halal')
    await fact('x_power_note', 'Energy Star design')
    await fact('x_board', 'ce marked board')
    await fact('x_purchase_cost', 'USD 4.20 per piece')
    await fact('unit_cost', 'USD 5.10')
    await fact('x_supplier_price', 'USD 3.30')
    await draftWith(await inquiry(43, 'Hello'), {})
    const values = sentValues()
      .values.map((v) => v.value)
      .join('|')
    expect(values).toContain('60 degrees')
    for (const gone of ['OEKO', 'FSC', 'halal', 'Energy', 'marked', '4.20', '5.10', '3.30']) expect(values, gone).not.toContain(gone)
    await sql("UPDATE fact SET valid_until = '2000-01-01' WHERE attribute_key LIKE 'x\\_%' OR attribute_key = 'unit_cost'")
  })

  it('says when the reference translation may not hold everything, and lists what came from the records', async () => {
    const id = await inquiry(44, 'Hello')
    const body = 'Dear [[BUYER]],\nThe beam angle is %angle%. We cannot accept returns. Please read our terms with care.\nBest regards'
    const whole = await draftWith(id, { body, translation: '您好 [[BUYER]]：光束角为 {{f1}}。我们不接受退货。请仔细阅读我方条款。\n此致' })
    expect(whole.draft.confirmed).toEqual(['60 degrees'])
    for (const translation of ['您好 [[BUYER]]：光束角为 {{f1}}。\n此致', '您好 [[BUYER]]：光束角为 {{f1}}。我们接受退货。请仔细阅读我方条款。\n此致']) {
      const short = await draftWith(id, { body, translation: translation.replace('{{f1}}', '%angle%') })
      expect(short.draft.translationDoubt, translation).toBe(true)
    }
  })

  it('leaves no name token in the text', async () => {
    const id = await inquiry(45, 'Hello')
    const result = await draftWith(id, { body: 'Dear [[BUYER]] of [[COMPANY]], [[SELLER9]] will write.' })
    expect(result.draft.body).not.toMatch(/\[\[/)
    expect(result.draft.body).toContain('[TBD]')
  })

  it('asks for the tick again after an old product revision was restored', async () => {
    const [product] = await sql<{ id: string }>("SELECT id::text AS id FROM product WHERE model_no = 'FL-200'")
    const productId = product?.id ?? ''
    const copy = (title: string) => ({ locale: 'en', title, description: null, sellingPoints: [], applications: [] })
    const put = async (expected: unknown, next: unknown, extra: Record<string, unknown> = {}) =>
      (await COPY(request({ expected, next, ...extra }, 'PUT'), { params: Promise.resolve({ productId, locale: 'en' }) })).status
    expect(await put(null, copy('One'))).toBe(200)
    expect(await put(copy('One'), copy('Two'))).toBe(200)
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`SELECT set_config('app.staff_id', $1, true), set_config('app.access_reason', 'test', true)`, [staffId])
      await tx.query(
        `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
         VALUES ($1, 'USER', $2, 'product.ai_copy_drafted', 'PRODUCT', $3, '{"locale":"en"}')`,
        [people.boss.tenantId, people.boss.userId, productId],
      )
    })
    const [latest] = await sql<{ r: number }>('SELECT max(revision) AS r FROM product_revision WHERE product_id = $1::uuid', [productId])
    const restored = await RESTORE(request({ revision: 1, expectedRevision: Number(latest?.r) }), { params: Promise.resolve({ productId }) })
    expect(restored.status).toBe(200)
    expect(await put(copy('One'), copy('Model text'))).toBe(409)
    expect(await put(copy('One'), copy('Model text'), { aiChecked: true })).toBe(200)
    // checked once: the next save of the member's own words needs no second tick
    expect(await put(copy('Model text'), copy('Model text, mine'))).toBe(200)
  })
})
