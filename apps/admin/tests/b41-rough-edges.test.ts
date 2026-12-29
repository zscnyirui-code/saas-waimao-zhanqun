// Batch 41: a member's own mail into a thread carries no "different address" warning, and everyone the wallet page
// admits sees low credits on the home page. Real migrations, real thread query and real home page.
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { createElement as h, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('next-intl/server', () => ({
  getLocale: async () => 'en',
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) => createTranslator({ locale: 'en', messages: MESSAGES.en, namespace }),
}))

import HomePage from '@/app/page'
import { readInquiryThreadInTx } from '@/server/inquiry-thread'

const uid = (n: number) => `b41e0000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B, INQUIRY] = [uid(1), uid(2), uid(3)]
const people = { OWNER: uid(11), ADMIN: uid(12), SALES: uid(13), GONE: uid(14), ELSEWHERE: uid(15) }

describe('b41 rough edges', () => {
  let tdb: TestDb
  const sql = (text: string, values: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(text, values)
    })

  beforeAll(async () => {
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    for (const [id, slug] of [
      [A, 'acme'],
      [B, 'other'],
    ]) {
      await sql(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [id, slug],
      )
    }
    for (const [role, id] of Object.entries(people)) {
      await sql('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)', [id, `${role.toLowerCase()}@member.test`, role])
    }
    for (const [tenant, user, role, status] of [
      [A, people.OWNER, 'OWNER', 'ACTIVE'],
      [A, people.ADMIN, 'ADMIN', 'ACTIVE'],
      [A, people.SALES, 'SALES', 'ACTIVE'],
      [A, people.GONE, 'SALES', 'SUSPENDED'],
      [B, people.ELSEWHERE, 'OWNER', 'ACTIVE'],
    ]) {
      await sql("INSERT INTO membership (tenant_id, user_id, role, status, suspended_at) VALUES ($1, $2, $3, $4, CASE WHEN $4 = 'SUSPENDED' THEN now() END)", [
        tenant,
        user,
        role,
        status,
      ])
    }
    await sql(`INSERT INTO inquiry (id, tenant_id, channel, message, buyer_email) VALUES ($1, $2, 'WEB_FORM', 'hello', 'buyer@b.test')`, [INQUIRY, A])
    for (const from of ['owner', 'gone', 'elsewhere', 'stranger']) {
      await sql(
        `INSERT INTO inbound_message (tenant_id, inquiry_id, provider_email_id, from_email, subject, body_text)
         VALUES ($1, $2, $3, $4, $3, 'b')`,
        [A, INQUIRY, from, ` ${from.toUpperCase()}@member.test`],
      )
    }
    await sql("INSERT INTO wallet (tenant_id, currency) VALUES ($1, 'USD')", [A])
  }, 120_000)
  afterAll(async () => {
    await tdb?.close()
  })

  it.each(['OWNER', 'SALES'] as const)("does not mark an active member's own address, read as %s", async (who) => {
    const entries = await createEntryDb(tdb.appDriver, 'admin').asTenant({ tenantId: A, userId: people[who], actor: 'MEMBER', readOnly: true }, (tx) =>
      readInquiryThreadInTx(tx, { id: INQUIRY, message: 'hello', receivedAt: new Date('2026-01-01T00:00:00Z') }, who === 'SALES'),
    )
    const marked = entries.filter((e) => e.otherAddress).length
    // the suspended member, the other workspace's owner and a stranger stay marked
    expect(marked).toBe(3)
  })

  it.each([
    ['OWNER', true],
    ['ADMIN', true],
    ['SALES', false],
  ] as const)('shows used-up credits on the home page to %s: %s', async (who, seen) => {
    ctx.session = { tenantId: A, userId: people[who] }
    const page = (await HomePage()) as ReactElement
    const html = renderToStaticMarkup(h(NextIntlClientProvider, { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' }, page))
    expect(html.includes('data-low-credits="empty"')).toBe(seen)
  })
})
