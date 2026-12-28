// Batch 27, inbox: the reply draft quotes only company facts and facts of the products the inquiry names, and the
// inbox rendered on the server is the same list as the inbox API. Real migrations (PGlite); the second tenant is the control.
import { isValidElement, type ReactNode } from 'react'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { GET as getInbox } from '@/app/api/merchant/inquiries/route'
import InquiriesPage from '@/app/inquiries/page'
import { SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'
import { generateMerchantInquiryBilingualDraft } from '@/server/inquiry-bilingual-draft'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), session: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/components/role-gate', () => ({ roleGate: async () => null }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))

const uid = (n: number) => `b2700000-3333-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenantId: uid(1), userId: uid(11) }
const B = { tenantId: uid(2), userId: uid(12) }
const VIEWER = { tenantId: uid(1), userId: uid(13) }
const CD12 = uid(21)
const CT20 = uid(22)
const UFO = uid(23)
const VARIANT = uid(24)
const PRODUCT_PAGE = uid(31)
const BASKET = uid(32)
const GENERAL = uid(33)
const ERASED = uid(34)

let fx: TestDb
let db: Db

async function sql(text: string, params: unknown[] = []) {
  await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    // the fact ledger only takes a confirmation from the signed-in member himself
    await tx.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [A.tenantId, A.userId])
    await tx.query(text, params)
  })
}

async function fact(subjectType: string, subjectId: string | null, key: string, text: string, status = 'CONFIRMED') {
  const confirmed = status === 'CONFIRMED'
  await sql(
    `INSERT INTO fact (tenant_id, subject_type, subject_id, attribute_key, value, origin, status, confirmed_by, confirmed_at)
     VALUES ($1, $2, $3::uuid, $4, $5::jsonb, 'OWNER_INPUT', $6, $7::uuid, $8::timestamptz)`,
    [A.tenantId, subjectType, subjectId, key, JSON.stringify({ t: 'text', text }), status, confirmed ? A.userId : null, confirmed ? new Date() : null],
  )
}

async function inquiry(id: string, message: string, extra: { viewed?: string[]; entryKind?: string; name?: string | null } = {}) {
  await sql(
    `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_email, message, viewed_product_ids, intake_signals, idempotency_key, buyer_country)
     VALUES ($1, $2, 'WEB_FORM', $3, $4, $5, $6::uuid[], $7::jsonb, $8, 'DE')`,
    [
      id,
      A.tenantId,
      extra.name === undefined ? 'Jonas Weber' : extra.name,
      'jonas@buyer.example.test',
      message,
      extra.viewed ?? [],
      JSON.stringify({ entryKind: extra.entryKind ?? 'CONTACT_FORM' }),
      `b27-${id}`,
    ],
  )
}

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://configured')
  fx = await createTestDb({ files: loadMigrations(), cache: false })
  db = createEntryDb(fx.appDriver, 'admin')
  mocks.getDb.mockResolvedValue(db)
  for (const [seller, slug] of [
    [A, 'b27-a'],
    [B, 'b27-b'],
  ] as const) {
    await sql(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, 'Synthetic Seller Ltd', 'Synthetic', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [seller.tenantId, slug],
    )
  }
  for (const [member, role] of [
    [A, 'OWNER'],
    [B, 'OWNER'],
    [VIEWER, 'VIEWER'],
  ] as const) {
    await sql(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'Synthetic')`, [member.userId, `${member.userId}@example.invalid`])
    await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [member.tenantId, member.userId, role])
  }
  for (const [id, model] of [
    [CD12, 'CD-12'],
    [CT20, 'CT-20'],
    [UFO, 'UFO-150'],
  ] as const) {
    await sql(`INSERT INTO product (id, tenant_id, model_no, name_zh, slug) VALUES ($1, $2, $3, $3, $4)`, [id, A.tenantId, model, model.toLowerCase()])
  }
  await sql(`INSERT INTO product_variant (id, tenant_id, product_id, model_no) VALUES ($1, $2, $3, 'CD-12-W')`, [VARIANT, A.tenantId, CD12])
  await fact('COMPANY', null, 'founded_year', 'company-2012')
  await fact('PRODUCT', CD12, 'wattage', 'cd12-watt')
  await fact('VARIANT', VARIANT, 'cct', 'cd12w-cct')
  await fact('PRODUCT', UFO, 'beam_angle', 'ufo-beam')
  await fact('PRODUCT', CT20, 'ip_rating', 'ct20-ip')
  await fact('PRODUCT', CD12, 'weight', 'cd12-unconfirmed', 'DRAFT')

  // CERTIFICATE facts are high risk and need a passed proof to confirm, which each certificate gives here
  for (const [n, models, text] of [
    [51, ['CD-12'], 'cert-for-cd12'],
    [52, ['CT-20'], 'cert-for-ct20'],
    [53, [], 'cert-for-company'],
  ] as const) {
    await sql(
      `INSERT INTO certificate (id, tenant_id, scheme_code, cert_number, holder_name, holder_is_self, claim_scope, applicable_models) VALUES ($1, $2, 'CE', $3, 'Synthetic', true, 'AS_HOLDER', $4::text[])`,
      [uid(n), A.tenantId, `T-${n}`, models],
    )
    await fact('CERTIFICATE', uid(n), 'certificate_statement', text, 'DRAFT')
    await sql(
      `INSERT INTO fact_evidence (tenant_id, fact_id, kind, certificate_id, check_status, checked_at, check_result) SELECT tenant_id, id, 'CERTIFICATE', $1::uuid, 'PASSED', now(), '{}'::jsonb FROM fact WHERE subject_id = $1::uuid`,
      [uid(n)],
    )
    await sql(`UPDATE fact SET status = 'CONFIRMED', confirmed_by = $2, confirmed_at = now() WHERE subject_id = $1::uuid`, [uid(n), A.userId])
  }

  await inquiry(PRODUCT_PAGE, 'Please quote CD-12', { viewed: [CD12] })
  await inquiry(BASKET, 'Bay project\n- CD-12 (High bay): 500\n- UFO-150 (UFO bay): 20', { entryKind: 'INQUIRY_CART', viewed: [CT20] })
  await inquiry(GENERAL, 'What do you make?')
  await inquiry(ERASED, '[erased]', { name: null })
  await sql(`UPDATE inquiry SET buyer_email = NULL WHERE id = $1`, [ERASED])
  await sql(`INSERT INTO inquiry_sender_block (tenant_id, kind, value, created_by) VALUES ($1, 'DOMAIN', 'buyer.example.test', $2)`, [A.tenantId, A.userId])
}, 120_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  await fx?.close()
})

async function draftFor(id: string) {
  const { draft } = await generateMerchantInquiryBilingualDraft(db, A, id, { uiLocale: 'en' })
  const stored = await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return tx.query<{ body: string; translation: string }>('SELECT body, translation FROM reply_draft WHERE id = $1::uuid', [draft.id])
  })
  expect(stored.rows[0]?.body).toBe(draft.body)
  return `${draft.body}\n${stored.rows[0]?.translation}`
}

describe('reply draft facts follow the products the inquiry names', () => {
  it('a product page inquiry gets company facts and that product only', async () => {
    const text = await draftFor(PRODUCT_PAGE)
    for (const wanted of ['company-2012', 'cd12-watt', 'cd12w-cct']) expect(text).toContain(wanted)
    for (const other of ['ct20-ip', 'ufo-beam', 'cd12-unconfirmed']) expect(text).not.toContain(other)
  })

  it('every basket line counts, and each fact says which product it belongs to', async () => {
    const text = await draftFor(BASKET)
    expect(text).toContain('CD-12 Rated Wattage: cd12-watt')
    expect(text).toContain('UFO-150 Beam Angle: ufo-beam')
    expect(text).toContain('CD-12-W cct: cd12w-cct')
    expect(text).toContain('- founded year: company-2012')
    expect(text).not.toContain('ct20-ip')
  })

  it('an inquiry naming no product gets company facts only', async () => {
    const text = await draftFor(GENERAL)
    expect(text).toContain('company-2012')
    for (const other of ['cd12-watt', 'cd12w-cct', 'ct20-ip', 'ufo-beam']) expect(text).not.toContain(other)
  })

  it('a certificate is quoted only when it covers the named product or every product', async () => {
    const named = await draftFor(PRODUCT_PAGE)
    expect(named).toContain('cert-for-cd12')
    expect(named).toContain('cert-for-company')
    expect(named).not.toContain('cert-for-ct20')
    const general = await draftFor(GENERAL)
    expect(general).toContain('cert-for-company')
    for (const other of ['cert-for-cd12', 'cert-for-ct20']) expect(general).not.toContain(other)
  })

  it('another workspace and a viewer cannot draft', async () => {
    await expect(generateMerchantInquiryBilingualDraft(db, B, PRODUCT_PAGE, {})).rejects.toMatchObject({ code: 'not_found' })
    await expect(generateMerchantInquiryBilingualDraft(db, VIEWER, PRODUCT_PAGE, {})).rejects.toMatchObject({ code: 'forbidden' })
  })
})

function findProps(node: unknown, type: unknown): Record<string, unknown> | null {
  if (Array.isArray(node)) return node.map((child) => findProps(child, type)).find(Boolean) ?? null
  if (!isValidElement<Record<string, unknown>>(node)) return null
  return node.type === type ? node.props : findProps(node.props.children, type)
}

async function firstRender() {
  const tree = await InquiriesPage({ searchParams: Promise.resolve({}) })
  return JSON.parse(JSON.stringify(findProps(tree, SalesInquiriesDesktop)?.initialInbox ?? null))
}

async function fromApi() {
  const res = await getInbox(new Request('http://admin.test/api/merchant/inquiries'))
  const json = await res.json()
  return json.data ?? json
}

describe('the server-loaded inbox is the inbox API list', () => {
  it.each([
    ['owner', A],
    ['viewer', VIEWER],
    ['other workspace', B],
  ])('%s', async (_name, session) => {
    mocks.session.mockResolvedValue(session)
    const [rendered, listed] = [await firstRender(), await fromApi()]
    expect(rendered).toEqual(listed)
    if (session === B) return expect(rendered.items).toEqual([])
    const erased = rendered.items.find((item: { id: string }) => item.id === ERASED)
    expect(erased).toMatchObject({ buyerErased: true })
    const row = rendered.items.find((item: { id: string }) => item.id === PRODUCT_PAGE)
    expect(row.insight).toBeTruthy()
    expect(row).toMatchObject({ reference: expect.stringMatching(/^INQ-/), newBuyerMessage: false, senderBlock: 'BLOCK_SENDER_DOMAIN' })
    if (session === VIEWER) expect(row).toMatchObject({ buyerEmail: null, buyerPhone: null, piiRedacted: true })
  })
})
