// D6-04 / F7-01: what the trade show and outreach pages say after a follow-up and an own-list import, through the real routes and pages on PGlite.
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), session: vi.fn(), locale: 'en' as 'en' | 'zh-CN' }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => mocks.locale }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

import { POST } from '@/app/api/r3r4/d6-f7/route'
import TradeShowsPage from '@/app/customers/trade-shows/page'
import CompliantOutreachPage from '@/app/marketing/outreach/page'

const ORIGIN = 'https://admin.neutral-host.test'
type Member = { tenantId: string; userId: string }
let tdb: TestDb
let n = 0

async function sql(text: string, params: unknown[] = []) {
  return (
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return tx.query<Record<string, unknown>>(text, params)
    })
  ).rows
}

async function member(tenantId: string, role: string): Promise<Member> {
  const [u] = await sql('INSERT INTO user_account (email,display_name) VALUES ($1,$1) RETURNING id::text AS id', [`u${++n}@example.test`])
  await sql("INSERT INTO membership (tenant_id,user_id,role,status) VALUES ($1::uuid,$2::uuid,$3,'ACTIVE')", [tenantId, u?.id, role])
  return { tenantId, userId: String(u?.id) }
}

async function owner(): Promise<Member> {
  const [t] = await sql(
    "INSERT INTO tenant (slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$1,$1,'SG','lighting','1.0','ACTIVE') RETURNING id::text AS id",
    [`d6f7-${++n}`],
  )
  return member(String(t?.id), 'OWNER')
}

async function post(who: Member, fields: Record<string, string>) {
  mocks.session.mockResolvedValue(who)
  const form = new FormData()
  for (const [k, v] of Object.entries(fields)) form.set(k, v)
  const res = await POST(new Request(`${ORIGIN}/api/r3r4/d6-f7`, { method: 'POST', headers: { accept: 'application/json', origin: ORIGIN }, body: form }))
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

async function render(page: unknown, who: Member) {
  mocks.session.mockResolvedValue(who)
  const el = await (page as (p: object) => Promise<ReactNode>)({ searchParams: Promise.resolve({}) })
  return renderToStaticMarkup(createElement('div', null, el))
}
const textOf = (html: string) => html.replace(/<!-- -->/g, '').replace(/<[^>]+>/g, ' ')

const importList = (who: Member, contactsText: string) =>
  post(who, {
    action: 'import_declared_contacts',
    declaredSource: 'OWN_PAST_CUSTOMERS',
    sourceStatement: 'Our own ERP export',
    explicitOptIn: 'false',
    contactsText,
  })
const stored = (who: Member) =>
  sql(
    'SELECT buyer_email_norm AS email, buyer_name AS name, buyer_company AS company, buyer_country AS country FROM outreach_declared_contact WHERE tenant_id = $1::uuid ORDER BY 1',
    [who.tenantId],
  )

/** A show with one hand-entered lead (no consent, country not verified) and its follow-up task. */
async function showWithTask(who: Member) {
  await post(who, {
    action: 'create_show',
    showName: `Fair ${++n}`,
    cityCountry: 'Berlin DE',
    boothNo: 'A1',
    startsOn: '2026-03-01',
    endsOn: '2026-03-03',
  })
  const showId = String((await sql('SELECT id::text AS id FROM trade_show_event WHERE tenant_id = $1::uuid', [who.tenantId]))[0]?.id)
  await post(who, { action: 'create_show_lead', showId, buyerName: 'Lena', buyerCompany: 'Lena GmbH', buyerEmail: 'lena@lead.example' })
  expect((await post(who, { action: 'generate_show_followups', showId })).status).toBe(200)
  return String((await sql('SELECT id::text AS id FROM trade_show_followup_task WHERE tenant_id = $1::uuid', [who.tenantId]))[0]?.id)
}
const followed = async (who: Member) => (await sql('SELECT followup_sent AS v FROM trade_show_lead WHERE tenant_id = $1::uuid', [who.tenantId]))[0]?.v

beforeAll(async () => {
  tdb = await createTestDb()
  mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
}, 120_000)
afterAll(async () => {
  await tdb?.close()
})
beforeEach(() => {
  mocks.locale = 'en'
})

describe('D6-04: a completed follow-up', () => {
  it('is no longer listed as not followed up, and only its own workspace can complete it', async () => {
    const a = await owner()
    const b = await owner()
    const viewer = await member(a.tenantId, 'VIEWER')
    const taskId = await showWithTask(a)
    expect((await post(b, { action: 'complete_followup_task', taskId })).status).toBe(404)
    expect((await post(viewer, { action: 'complete_followup_task', taskId })).status).toBe(403)
    expect(await followed(a)).toBe(false)

    expect((await post(a, { action: 'complete_followup_task', taskId })).status).toBe(200)
    expect(await followed(a)).toBe(true)
    const en = textOf(await render(TradeShowsPage, a))
    expect(en).toContain('Followed Up')
    expect(en).not.toContain('Follow-up Not Sent')
    mocks.locale = 'zh-CN'
    const zh = textOf(await render(TradeShowsPage, a))
    expect(zh).toContain('已跟进')
    expect(zh).not.toContain('未自动外发')
  }, 60_000)
})

describe('zh-CN pages show no raw codes, and checkbox rows are tall enough to tap', () => {
  it('trade shows and outreach', async () => {
    const a = await owner()
    await showWithTask(a)
    await importList(a, 'jo@list.example, Jo, Jo Co, US')
    await post(a, { action: 'create_sequence', sequenceName: 'After the fair', audienceSource: 'TRADE_SHOW_OPTIN' })
    mocks.locale = 'zh-CN'
    const shows = await render(TradeShowsPage, a)
    const outreach = await render(CompliantOutreachPage, a)
    expect(textOf(shows)).not.toMatch(/\bNORMAL\b|\bHIGH\b|No Outreach Consent|Unknown/)
    expect(textOf(outreach)).not.toMatch(/TRADE_SHOW_OPTIN|OWN_PAST_CUSTOMERS|\bDRAFT\b|No Prior Opt-In|\/day/)
    for (const html of [shows, outreach]) {
      const boxLabels = [...html.matchAll(/<label class="([^"]*)"[^>]*><input type="checkbox"/g)]
      expect(boxLabels.length).toBeGreaterThan(0)
      for (const [, cls] of boxLabels) expect(cls).toContain('min-h-11')
    }
  }, 60_000)
})

describe('zh-CN pages show country rules and follow-up notes in words', () => {
  it('labels every country rule in both languages and words a stored note in the reader’s language', async () => {
    const a = await owner()
    const b = await owner()
    await showWithTask(a)
    await importList(a, ['de@list.example, D, D Co, DE', 'us@list.example, U, U Co, US', 'br@list.example, B, B Co, BR'].join('\n'))
    const note = async () => String((await sql('SELECT reminder_note AS v FROM trade_show_followup_task WHERE tenant_id = $1::uuid', [a.tenantId]))[0]?.v)
    const before = await note()

    for (const locale of ['en', 'zh-CN'] as const) {
      mocks.locale = locale
      const outreach = textOf(await render(CompliantOutreachPage, a))
      expect(outreach).not.toMatch(/STRICT_PRIOR_OPT_IN|B2B_OPT_OUT_CAN_SPAM|DEFAULT_PRIOR_OPT_IN|UNVERIFIED_COUNTRY/)
      for (const label of locale === 'en'
        ? ['Prior opt-in required', 'Opt-out allowed (CAN-SPAM)', 'Prior opt-in required by platform policy', 'Country not verified']
        : ['须事前同意', '允许退订制（CAN-SPAM）', '按平台规则须事前同意', '国家未核实'])
        expect(outreach).toContain(label)
    }
    const zhOutreach = textOf(await render(CompliantOutreachPage, a))
    expect(zhOutreach).not.toMatch(/Unknown ·|Blocked until recipient/)

    const zh = textOf(await render(TradeShowsPage, a))
    expect(zh).not.toMatch(/Follow up with|RFQ inbox reply only|Booth note/)
    expect(zh).toContain('跟进 Lena（Lena GmbH）：仅在收件箱一对一回复询盘（未同意接收营销邮件）。')
    mocks.locale = 'en'
    expect(textOf(await render(TradeShowsPage, a))).toContain('Follow up with Lena (Lena GmbH)')
    mocks.locale = 'zh-CN'
    expect(textOf(await render(TradeShowsPage, b))).not.toContain('Lena')
    expect(await note()).toBe(before)
  }, 60_000)
})

describe('F7-01: an own-list file', () => {
  it.each([
    ['semicolons', 'Email;Name;Company;Country\nann@a.example;Ann;"Acme; Lights";DE'],
    ['tabs, with an empty first cell', 'Note\tEmail\tName\tCompany\tCountry\n\tann@a.example\tAnn\tAcme; Lights\tDE'],
    ['a quoted cell over two lines', 'Email,Name,Company,Notes,Country\nann@a.example,Ann,"Acme; Lights","met at booth\ncall in May",DE'],
  ])('is read with %s', async (_label, file) => {
    const a = await owner()
    const res = await importList(a, file)
    expect(res.body).toMatchObject({ importedCount: 1, invalidLines: 0 })
    expect(await stored(a)).toEqual([{ email: 'ann@a.example', name: 'Ann', company: 'Acme; Lights', country: 'DE' }])
  })

  it('a stray quote does not swallow the lines after it', async () => {
    const a = await owner()
    const res = await importList(a, 'Email,Name,Company,Country\nann@a.example,"Ann,Acme,DE\nbo@b.example,Bo,Bo Co,FR')
    expect(res.body).toMatchObject({ importedCount: 1, invalidLines: 1 })
    expect((await stored(a)).map((r) => r.email)).toEqual(['bo@b.example'])
  })

  it('counts an address listed twice as one contact and keeps the company given once', async () => {
    const a = await owner()
    const b = await owner()
    const viewer = await member(a.tenantId, 'VIEWER')
    const file = 'Email,Name,Company,Country\nann@a.example,Ann,Acme,DE\nANN@a.example,Ann Lee,,DE'
    expect((await importList(viewer, file)).status).toBe(403)
    expect((await importList(a, file)).body).toMatchObject({ importedCount: 1, invalidLines: 0 })
    expect(await stored(a)).toEqual([{ email: 'ann@a.example', name: 'Ann Lee', company: 'Acme', country: 'DE' }])
    expect(await stored(b)).toEqual([])
  })
})
