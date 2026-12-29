// Batch 40: what a buyer reads at the head of an outreach mail, through the real route and page on PGlite.
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), session: vi.fn(), locale: 'en' as 'en' | 'zh-CN' }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => mocks.locale }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

import { POST } from '@/app/api/r3r4/d6-f7/route'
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

const INTERNAL = 'DE Messe internal'
type Mail = { from: string; reply_to?: string; to: string[]; subject: string; text: string }
let mails: Mail[] = []

async function northgate() {
  const who = await owner()
  await sql("UPDATE tenant SET legal_name = '北门灯饰有限公司', display_name_zh = '北门灯饰有限公司' WHERE id = $1::uuid", [who.tenantId])
  await sql(
    `INSERT INTO company_profile (tenant_id, short_names, registered_address) VALUES ($1::uuid, '{"en":"Northgate Lighting"}', '12 Harbour Road, Penang 10200')`,
    [who.tenantId],
  )
  await post(who, {
    action: 'import_declared_contacts',
    declaredSource: 'OWN_PAST_CUSTOMERS',
    sourceStatement: 'Our own ERP export',
    explicitOptIn: 'true',
    contactsText: `buyer${++n}@list.example, Jo, Jo Co, US`,
  })
  return who
}

const sequenceOf = async (who: Member) =>
  (
    await sql(
      'SELECT id::text AS id, first_message_draft AS draft, first_message_approved_at AS approved, status FROM outreach_sequence WHERE tenant_id = $1::uuid',
      [who.tenantId],
    )
  )[0] as { id: string; draft: string; approved: Date | null; status: string }

async function create(who: Member, extra: Record<string, string> = {}) {
  const res = await post(who, {
    action: 'create_sequence',
    sequenceName: INTERNAL,
    audienceSource: 'EXISTING_BUYERS',
    firstMessageDraft: 'Hello, we would like to show you our new products.',
    ...extra,
  })
  expect(res.status).toBe(200)
  return (await sequenceOf(who)).id
}
const approve = (who: Member, sequenceId: string, extra: Record<string, string> = {}) =>
  post(who, { action: 'approve_sequence_first_message', sequenceId, confirmFirstMessageApproved: 'true', ...extra })
async function send(who: Member, sequenceId: string) {
  mails = []
  const res = await post(who, { action: 'toggle_sequence', sequenceId, status: 'ACTIVE' })
  expect([res.status, res.body.code]).toEqual([200, undefined])
  return mails[0] as Mail
}

describe('b40: the outreach mail', () => {
  beforeAll(async () => {
    tdb = await createTestDb()
    mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(12))
    vi.stubEnv('RESEND_FROM_EMAIL', 'no-reply@mail.neutral-host.test')
    vi.stubEnv('PUBLIC_ADMIN_ORIGIN', ORIGIN)
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      mails.push(JSON.parse(String(init?.body)) as Mail)
      return Response.json({ id: `m${mails.length}` })
    })
  }, 120_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  it('has the subject the merchant wrote and approved, from the company with a reply address', async () => {
    const who = await northgate()
    const id = await create(who, { subject: 'New LED panels' })
    const page = textOf(await render(CompliantOutreachPage, who))
    expect(page).toContain('New LED panels')
    expect(page).toContain('Northgate Lighting')
    expect((await approve(who, id)).status).toBe(200)
    const mail = await send(who, id)
    expect(mail.subject).toBe('New LED panels')
    expect(mail.from).toBe('"Northgate Lighting" <no-reply@mail.neutral-host.test>')
    expect(mail.reply_to).toMatch(/@example\.test$/)
    expect(`${mail.subject}\n${mail.text}`).not.toContain(INTERNAL)
    expect(mail.text.startsWith('Hello, we would like')).toBe(true)
    expect(mail.text).toContain('/api/public/unsubscribe/')
  }, 60_000)

  it('keeps an approved sequence without a subject working, under the company name, and shows it first', async () => {
    const who = await northgate()
    const id = await create(who)
    await approve(who, id)
    const page = textOf(await render(CompliantOutreachPage, who))
    expect(page).toMatch(/Subject the buyer sees:\s+Northgate Lighting/)
    expect((await send(who, id)).subject).toBe('Northgate Lighting')
  }, 60_000)

  it('sends an old one-line draft that starts with "Subject:" whole, and never a placeholder', async () => {
    const who = await northgate()
    const id = await create(who)
    await approve(who, id)
    const old = 'Subject: New LED panels Hello Jo, we would like to show you our new products for 2027.'
    const set = (draft: string) => sql('UPDATE outreach_sequence SET first_message_draft = $2 WHERE id = $1::uuid', [id, draft])
    await set('Subject: Only a subject\n\n')
    const res = await post(who, { action: 'toggle_sequence', sequenceId: id, status: 'ACTIVE' })
    expect([res.status, res.body.code]).toEqual([409, 'first_message_approval_required'])
    await set(old)
    const mail = await send(who, id)
    expect(mail.text.startsWith(old)).toBe(true)
    expect(mail.subject).toBe('Northgate Lighting')
  }, 60_000)

  it('does not approve a subject with no body', async () => {
    const who = await northgate()
    const id = await create(who, { subject: 'A subject long enough', firstMessageDraft: '' })
    expect((await approve(who, id)).body.code).toBe('first_message_draft_required')
  }, 60_000)

  it('asks for approval again when only the subject changes', async () => {
    const who = await northgate()
    const id = await create(who, { subject: 'First subject' })
    await approve(who, id)
    const body = 'Hello, we would like to show you our new products.'
    const res = await post(who, { action: 'update_first_message_draft', sequenceId: id, subject: 'Second subject', firstMessageDraft: body })
    expect(res.body.approvalCleared).toBe(true)
    expect((await sequenceOf(who)).approved).toBeNull()
    await approve(who, id, { subject: 'Second subject', firstMessageDraft: body })
    expect((await send(who, id)).subject).toBe('Second subject')
  }, 60_000)
})
