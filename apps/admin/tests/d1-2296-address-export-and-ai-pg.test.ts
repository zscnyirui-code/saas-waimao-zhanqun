// #2296: the buyer's delivery address and call time leave the workspace only where they may. The full download carries both, the masked
// one omits the address, and no draft writer gets the address, neither from its column nor repeated in the message.
// Real migrations (PGlite); only the model provider is stubbed.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST as aiDraft } from '@/app/api/merchant/inquiries/[inquiryId]/ai-draft/route'
import { POST as bilingualDraft } from '@/app/api/merchant/inquiries/[inquiryId]/generate-draft/route'
import InquiryStudioPage from '@/app/inquiries/studio/page'
import { exportDataset } from '@/server/data-export'
import { listMerchantInboxInquiries, readMerchantInquiryDetail } from '@/server/merchant-inquiries-workbench'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session, requireSession: async () => who.session }))
vi.mock('@/components/app-shell', () => ({ AppShell: (props: unknown) => props }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))

const uid = (n: number) => `a2296000-3333-4000-8000-${String(n).padStart(12, '0')}`
const owner = { tenantId: uid(1), userId: uid(11) }
const viewer = { tenantId: uid(1), userId: uid(12) }
const stranger = { tenantId: uid(2), userId: uid(13) }
const staffId = uid(90)
const ADDRESS = 'Industriestr. 14, Haus C, 80331 Munich, Germany'
const CALL_TIME = '15:00 UTC'
const OPENING = '500 pcs of FL-200 for our Munich team, installed all over Germany.'

/** What a buyer may write under the opening line: [name, address in its column, the message, what must not reach a draft]. */
const REPEATED: readonly (readonly [string, string, string, readonly string[]])[] = [
  ['nowhere', ADDRESS, OPENING, []],
  ['as it is', ADDRESS, `${OPENING} Ship to ${ADDRESS}.`, ['Industriestr', 'Haus C', '80331']],
  ['in capitals over several lines', ADDRESS, `${OPENING}\nINDUSTRIESTR. 14,\n  Haus C,\n80331   MUNICH`, ['industriestr', '80331']],
  ['only its street', ADDRESS, `${OPENING} The door is at industriestr.  14 behind the station.`, ['industriestr']],
  ['only its postcode and town', ADDRESS, `${OPENING} Freight to 80331 Munich please.`, ['80331']],
  [
    'written in lines in the form and with commas in the message',
    'Industriestr. 14\nHaus C\n80331 Munich\nGermany',
    `${OPENING} Send it to ${ADDRESS}`,
    ['Industriestr', '80331'],
  ],
  ['in Chinese', '宁波市北仑区明州路 88 号', `${OPENING} 请寄到宁波市北仑区明州路 88 号，谢谢`, ['明州路', '北仑区']],
  [
    'with characters a pattern would read as its own',
    'Unit 5 (Rear) [B+], 12 Dock Rd.',
    `${OPENING} Use Unit 5 (Rear) [B+], 12 Dock Rd.`,
    ['Dock Rd', 'Unit 5'],
  ],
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
  for (const [tenantId, slug] of [
    [owner.tenantId, 'pr2296-a'],
    [stranger.tenantId, 'pr2296-b'],
  ])
    await sql(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, 'Acme', 'Acme', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [tenantId, slug],
    )
  for (const [person, name, role] of [
    [owner, 'owner', 'OWNER'],
    [viewer, 'viewer', 'VIEWER'],
    [stranger, 'stranger', 'OWNER'],
  ] as const) {
    await sql('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)', [person.userId, `${name}@pr2296.test`, name])
    await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [person.tenantId, person.userId, role])
  }
  for (const [i, [, address, message]] of REPEATED.entries())
    await sql(
      `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_email, buyer_phone, message, idempotency_key, buyer_country, language, shipping_address, preferred_call_time)
       VALUES ($1, $2, 'WEB_FORM', 'Jonas Weber', $3, '+49 151 23456789', $4, $5, 'DE', 'en', $6, $7)`,
      [inquiryOf(i), owner.tenantId, `jonas${i}@buyer.example.test`, message, `pr2296-inquiry-key-${i}`, address, CALL_TIME],
    )
  await sql(
    `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, message, idempotency_key, shipping_address, preferred_call_time)
     VALUES ($1, $2, 'WEB_FORM', 'Other', 'Hello', 'pr2296-other-key-0001', 'Rue Etrangere 7, Lyon', '07:00 UTC')`,
    [uid(200), stranger.tenantId],
    stranger.tenantId,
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

describe('the inquiries download', () => {
  const download = async (session: typeof owner, format: 'CSV' | 'JSON', piiRedacted: boolean) =>
    (await exportDataset(adminDb, session, { scope: 'INQUIRIES_LEADS', format, piiRedacted })).content
  type ExportRow = Record<string, string | null>
  const jsonRows = async (session: typeof owner, piiRedacted: boolean) => JSON.parse(await download(session, 'JSON', piiRedacted)) as ExportRow[]

  it('carries both values in columns of their own when it is not masked', async () => {
    const rows = await jsonRows(owner, false)
    expect(rows).toHaveLength(REPEATED.length)
    for (const [, address, message] of REPEATED)
      expect(rows.filter((r) => r.message === message)).toMatchObject([{ shippingAddress: address, preferredCallTime: CALL_TIME }])
    const csv = await download(owner, 'CSV', false)
    const header = csv.split('\n')[0]?.split(',') ?? []
    expect(header.filter((c) => c === 'shippingAddress' || c === 'preferredCallTime')).toHaveLength(2)
    expect(csv).toContain(`"${ADDRESS}"`)
    expect(csv).toContain(CALL_TIME)
  })

  it('omits the address when it is masked, and keeps the call time', async () => {
    const rows = await jsonRows(owner, true)
    expect(rows).toHaveLength(REPEATED.length)
    for (const row of rows) expect(row).toMatchObject({ shippingAddress: null, preferredCallTime: CALL_TIME })
    for (const format of ['CSV', 'JSON'] as const) {
      const text = await download(owner, format, true)
      expect(text).not.toMatch(/Industriestr|80331|明州路|Dock Rd/i)
      expect(text).toContain('shippingAddress')
    }
  })

  it('holds no address of another workspace', async () => {
    expect(await download(owner, 'JSON', false)).not.toContain('Rue Etrangere')
    const theirs = await jsonRows(stranger, false)
    expect(theirs).toMatchObject([{ shippingAddress: 'Rue Etrangere 7, Lyon', preferredCallTime: '07:00 UTC' }])
    expect(theirs).toHaveLength(1)
  })
})

describe('the inquiry in the workspace', () => {
  it('another workspace cannot open it, and finds nothing by its address', async () => {
    await expect(readMerchantInquiryDetail(adminDb, stranger, inquiryOf(0))).rejects.toMatchObject({ code: 'not_found' })
    expect((await listMerchantInboxInquiries(adminDb, stranger, 'Industriestr')).items).toEqual([])
    expect((await listMerchantInboxInquiries(adminDb, owner, 'Rue Etrangere')).items).toEqual([])
  })

  it('a read-only member gets neither the address nor a way to find out by searching', async () => {
    const { inquiry } = await readMerchantInquiryDetail(adminDb, viewer, inquiryOf(0))
    expect(inquiry).toMatchObject({ shippingAddress: null, hasShippingAddress: true, preferredCallTime: CALL_TIME, piiRedacted: true })
    // this inquiry has the address in its column only
    const hits = (await listMerchantInboxInquiries(adminDb, viewer, 'Haus C, 80331')).items.map((i) => i.id)
    expect(hits).not.toContain(inquiryOf(0))
    expect((await listMerchantInboxInquiries(adminDb, owner, 'Haus C, 80331')).items.map((i) => i.id)).toContain(inquiryOf(0))
  })
})

describe('the studio page', () => {
  type Shown = { id: string; shippingAddress?: string | null; hasShippingAddress?: boolean; preferredCallTime?: string | null }
  const find = (node: unknown): Shown[] | undefined => {
    if (Array.isArray(node)) return node.map(find).find(Boolean)
    if (!node || typeof node !== 'object') return
    // the stubbed shell answers its props, everything else on the page is an element
    const props = (node as { props?: Record<string, unknown> }).props ?? (node as Record<string, unknown>)
    return (props.initialSnapshot as { inquiries: Shown[] } | undefined)?.inquiries ?? find(props.children)
  }
  const first = async () => (find(await InquiryStudioPage()) ?? []).find((i) => i.id === inquiryOf(0))

  it('hands the address to a member who may see it, and only the fact that there is one to a read-only member', async () => {
    expect(await first()).toMatchObject({ shippingAddress: ADDRESS, preferredCallTime: CALL_TIME })
    who.session = viewer
    const shown = await first()
    expect(shown).toMatchObject({ shippingAddress: null, hasShippingAddress: true, preferredCallTime: CALL_TIME })
    expect(JSON.stringify(shown)).not.toContain('Industriestr')
  })
})

const ask = (route: typeof aiDraft, inquiryId: string, body: Record<string, unknown>) =>
  route(
    new Request('https://admin.test/api', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://admin.test' },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ inquiryId }) },
  )
const cases = REPEATED.map(([name, , , secrets], i) => [name, inquiryOf(i), secrets] as const)
const leaked = (text: string, secrets: readonly string[]) => secrets.filter((secret) => text.toLowerCase().includes(secret.toLowerCase()))

describe('the draft a model writes', () => {
  it.each(cases)('sends no delivery address when the buyer repeats it %s', async (_name, inquiryId, secrets) => {
    const res = await ask(aiDraft, inquiryId, { requestKey: crypto.randomUUID(), language: 'en', tone: 'DETAILED', uiLocale: 'zh-CN' })
    expect(res.status).toBe(200)
    expect(sent).toHaveLength(1)
    const payload = (JSON.parse(sent[0] ?? '{}') as { messages: { content: string }[] }).messages.map((m) => m.content).join('\n')
    expect(leaked(payload, secrets.length > 0 ? secrets : ['Industriestr', 'Haus C', '80331'])).toEqual([])
    // what the buyer asked for is still there, with the town and the country as plain words
    expect(payload).toContain('for our Munich team, installed all over Germany.')
  })
})

describe('the draft written without a model', () => {
  it.each(cases)('repeats no delivery address when the buyer wrote it %s', async (_name, inquiryId, secrets) => {
    const res = await ask(bilingualDraft, inquiryId, { mode: 'generate', language: 'en', tone: 'DETAILED', uiLocale: 'zh-CN' })
    expect(res.status).toBe(200)
    const answer = JSON.stringify(await res.json())
    const stored = JSON.stringify(await sql('SELECT * FROM reply_draft WHERE inquiry_id = $1', [inquiryId]))
    const hidden = secrets.length > 0 ? secrets : ['Industriestr', 'Haus C', '80331']
    expect(leaked(answer, hidden)).toEqual([])
    expect(leaked(stored, hidden)).toEqual([])
    expect(answer).toContain('for our Munich team')
    expect(sent).toEqual([])
  })
})
