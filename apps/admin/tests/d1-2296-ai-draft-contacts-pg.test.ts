// #2296, review round 1 (S2, S5): through the real draft routes. Whatever stands in the address column, the prompt that leaves for the model
// carries no contact and no name of the buyer (S2), and a reply written for the buyer never shows a mark of the masking (S5).
// Real migrations (PGlite); only the model provider is stubbed.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST as aiDraft } from '@/app/api/merchant/inquiries/[inquiryId]/ai-draft/route'
import { POST as bilingualDraft } from '@/app/api/merchant/inquiries/[inquiryId]/generate-draft/route'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session, requireSession: async () => who.session }))

const uid = (n: number) => `b2296000-3333-4000-8000-${String(n).padStart(12, '0')}`
const owner = { tenantId: uid(1), userId: uid(11) }
const staffId = uid(90)

const WITH_CONTACTS =
  'Please quote 500 pcs of FL-200. I am Jonas Weber, write to jonas@buyer.example.test or +49 151 23456789, IBAN DE89 3704 0044 0532 0130 00.'
/** what the model reads of it, with or without an address */
const FOR_MODEL = 'Please quote 500 pcs of FL-200. I am [[BUYER]], write to [removed] or [removed], IBAN [removed].'
const NO_ADDRESS = ['.', '...', '-', '@', ',']
const REPEATED = [
  { language: 'en', address: '12 Dock Road, 80331 Munich', message: 'Please ship 500 pcs of FL-200 to 12 Dock Road, 80331 Munich before May.' },
  { language: 'de', address: 'Industriestr. 14\n80331 Munich', message: 'Bitte 500 pcs FL-200 an Industriestr. 14, 80331 Munich senden, danke.' },
  { language: 'zh-CN', address: '宁波市北仑区明州路88号', message: 'FL-200 报价 500 件，请寄到宁波市北仑区明州路88号，谢谢' },
] as const
/** Round 2 (K1): Chinese text runs on without spaces, so the details touch each other and the words around them. */
const RUN_ON = [
  { address: null, message: 'FL-200 报价500件，邮箱jonas@buyer.example.test电话13800138000谢谢' },
  { address: null, message: 'FL-200 报价500件，请联系anna@licht.test手机13800138000或微信wx_anna88' },
  { address: '深圳市南山区科技园路12号', message: 'FL-200 报价500件，寄到科技园路12号，邮箱anna@licht.test電話0912-345-678' },
  { address: '.', message: 'FL-200 报价500件，anna@licht.test+49 151 2345678' },
] as const
const INQUIRIES: readonly { readonly address: string | null; readonly message: string; readonly language: string }[] = [
  ...[null, ...NO_ADDRESS].map((address) => ({ address, message: WITH_CONTACTS, language: 'en' })),
  ...REPEATED,
  ...RUN_ON.map((one) => ({ ...one, language: 'zh-CN' })),
]
const inquiryOf = (i: number) => uid(100 + i)

let tdb: TestDb
let adminDb: Db
let sent: string[] = []

const sql = <R = Record<string, unknown>>(text: string, values: unknown[] = [], tenantId = owner.tenantId) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [tenantId, owner.userId])
    return (await tx.query<R>(text, values)).rows
  })

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://configured')
  vi.stubEnv('AI_GATEWAY_API_KEY', 'x'.repeat(8))
  vi.stubEnv('AI_GATEWAY_BASE_URL', 'https://models.neutral-host.test/v1')
  vi.stubEnv('AI_GATEWAY_MODEL', 'neutral-text')
  vi.stubEnv('AI_GATEWAY_DATA_REGION', 'SG')
  vi.stubGlobal('fetch', async (_url: unknown, init?: RequestInit) => {
    sent.push(String(init?.body))
    const content = JSON.stringify({
      subject: 'Re: FL-200',
      body: 'Dear [[BUYER]],\n\nThe unit price is [TBD].',
      translation: '您好 [[BUYER]]：单价待定 [TBD]。',
    })
    return Response.json({ choices: [{ message: { content } }], usage: { prompt_tokens: 1000, completion_tokens: 500 } })
  })

  tdb = await createTestDb({ files: loadMigrations(), cache: false })
  adminDb = createEntryDb(tdb.appDriver, 'admin')
  who.getDb.mockResolvedValue(adminDb)
  await sql(`INSERT INTO user_account (id, email, display_name) VALUES ($1, 'staff@pr2296.test', 'staff')`, [staffId])
  await sql(`INSERT INTO staff_account (user_id, role) VALUES ($1::uuid, 'PLATFORM_ADMIN')`, [staffId])
  await sql(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, 'pr2296-r1', 'Acme', 'Acme', 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [owner.tenantId],
  )
  await sql(`INSERT INTO user_account (id, email, display_name) VALUES ($1, 'owner@pr2296.test', 'owner')`, [owner.userId])
  await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [owner.tenantId, owner.userId])
  for (const [i, { address, message, language }] of INQUIRIES.entries())
    await sql(
      `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_email, buyer_phone, message, idempotency_key, buyer_country, language, shipping_address)
       VALUES ($1, $2, 'WEB_FORM', 'Jonas Weber', $3, '+49 151 23456789', $4, $5, 'DE', $6, $7)`,
      [inquiryOf(i), owner.tenantId, 'jonas@buyer.example.test', message, `pr2296-inquiry-key-${i}`, language, address],
    )
  await sql(`INSERT INTO product (tenant_id, model_no, name_zh, slug) VALUES ($1, 'FL-200', '投光灯', 'fl-200')`, [owner.tenantId])
  await sql(`INSERT INTO price_list (id, version, status, markup_bps, effective_from, change_note) VALUES ($1, 1, 'DRAFT', 3000, now(), 't')`, [uid(91)])
  await sql(
    `INSERT INTO model_endpoint (id, key, provider, model, base_url, hosting, data_region, allows_personal_data, enabled)
     VALUES ($1, 'neutral-text', 'neutral', 'neutral-text', 'https://models.neutral-host.test/v1', 'VENDOR', 'SG', true, true)`,
    [uid(92)],
  )
  await sql(
    `INSERT INTO price_item (price_list_id, markup_bps, kind, code, unit, model_endpoint_id, provider, model, data_region,
       input_cost_per_mtok_micros, output_cost_per_mtok_micros, cached_cost_per_mtok_micros,
       input_price_per_mtok_micros, output_price_per_mtok_micros, cached_price_per_mtok_micros)
     VALUES ($1::uuid, 3000, 'MODEL', 'neutral-text', 'TOKEN', $2::uuid, 'neutral', 'neutral-text', 'SG', 1000000, 2000000, 200000, 1300000, 2600000, 260000)`,
    [uid(91), uid(92)],
  )
  await sql(`UPDATE price_list SET status = 'PUBLISHED', published_by = $2::uuid, effective_from = now() WHERE id = $1::uuid`, [uid(91), staffId])
  await sql(`INSERT INTO wallet (tenant_id, currency) VALUES ($1::uuid, 'USD')`, [owner.tenantId])
  await sql(
    `INSERT INTO credit_grant (tenant_id, currency, amount_micros, reason, granted_by, idempotency_key) VALUES ($1::uuid, 'USD', 5000000, 'test', $2::uuid, 'g1')`,
    [owner.tenantId, staffId],
  )
}, 120_000)

beforeEach(() => {
  sent = []
  who.session = owner
})

afterAll(async () => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  await tdb?.close()
}, 60_000)

const ask = (route: typeof aiDraft, inquiryId: string, body: Record<string, unknown>) =>
  route(
    new Request('https://admin.test/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://admin.test' },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ inquiryId }) },
  )

describe('S2: the prompt of the AI draft', () => {
  it.each([null, ...NO_ADDRESS].map((address, i) => [address, inquiryOf(i)] as const))(
    'carries no contact and no name of the buyer when the address is %j',
    async (_address, inquiryId) => {
      const res = await ask(aiDraft, inquiryId, { requestKey: crypto.randomUUID(), language: 'en', tone: 'DETAILED', uiLocale: 'en' })
      expect(res.status).toBe(200)
      expect(sent).toHaveLength(1)
      const prompt = (JSON.parse(sent[0] ?? '{}') as { messages: { content: string }[] }).messages.map((m) => m.content).join('\n')
      expect(['jonas@', 'buyer.example.test', '23456789', '3704', 'Jonas', 'Weber'].filter((piece) => prompt.includes(piece))).toEqual([])
      expect(prompt).toContain(FOR_MODEL)
    },
  )
})

describe('K1: a telephone number that follows without a space', () => {
  const cases = RUN_ON.map(({ message }, i) => [message, inquiryOf(1 + NO_ADDRESS.length + REPEATED.length + i)] as const)
  const PIECES = ['13800138000', '0912', '345-678', '2345678', 'anna', 'jonas@', 'licht.test', 'example.test']

  it.each(cases)('is not in the prompt of the AI draft: %s', async (_message, inquiryId) => {
    const res = await ask(aiDraft, inquiryId, { requestKey: crypto.randomUUID(), language: 'zh-CN', tone: 'DETAILED', uiLocale: 'zh-CN' })
    expect(res.status).toBe(200)
    expect(sent).toHaveLength(1)
    const prompt = (JSON.parse(sent[0] ?? '{}') as { messages: { content: string }[] }).messages.map((m) => m.content).join('\n')
    expect(prompt).toContain('报价500件')
    expect(PIECES.filter((piece) => prompt.includes(piece))).toEqual([])
  })

  it.each(cases)('the draft written without a model asks no model: %s', async (_message, inquiryId) => {
    const res = await ask(bilingualDraft, inquiryId, { mode: 'generate', language: 'zh-CN', tone: 'DETAILED', uiLocale: 'zh-CN' })
    expect(res.status).toBe(200)
    expect(sent).toEqual([])
  })
})

describe('S5: the reply written without a model', () => {
  const cases = REPEATED.flatMap(({ language }, i) =>
    (['SHORT', 'DETAILED', 'FOLLOW_UP'] as const).map((tone) => [language, tone, inquiryOf(i + 1 + NO_ADDRESS.length)] as const),
  )
  it.each(cases)('%s, %s: shows the buyer neither the address nor a mark in its place', async (language, tone, inquiryId) => {
    const res = await ask(bilingualDraft, inquiryId, { mode: 'generate', language, tone, uiLocale: 'zh-CN' })
    expect(res.status).toBe(200)
    const drafts = await sql<{ subject: string; body: string; translation: string }>(
      'SELECT subject, body, translation FROM reply_draft WHERE inquiry_id = $1 ORDER BY created_at DESC, id LIMIT 1',
      [inquiryId],
    )
    expect(drafts).toHaveLength(1)
    const texts = [...Object.values(drafts[0] ?? {}), JSON.stringify(await res.json())].join('\n')
    expect(texts).toContain('500')
    expect(['Dock Road', 'Industriestr', '80331', '明州路', '北仑区'].filter((piece) => texts.includes(piece))).toEqual([])
    expect(texts).not.toMatch(/\[\s*removed\s*\]/i)
    // the words around the address are still quoted
    if (tone !== 'SHORT') expect(drafts[0]?.body).toContain('FL-200')
    expect(sent).toEqual([])
  })
})
