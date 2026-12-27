// Batch 19 browser walk: the phone pages and the inquiries page hand their components the member's permissions.
import { isValidElement, type ReactNode } from 'react'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('@/components/app-shell', () => ({ AppShell: (props: { children: ReactNode }) => props.children }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))

import InquiryDetailPage from '@/app/inquiries/[inquiryId]/page'
import InquiriesPage from '@/app/inquiries/page'
import MobileProductsPage from '@/app/mobile/products/page'
import MobileQuotesPage from '@/app/mobile/quotes/page'

/** The value of `name` on every element in the tree that carries it. */
function props(node: unknown, name: string): unknown[] {
  if (Array.isArray(node)) return node.flatMap((child) => props(child, name))
  if (!isValidElement(node)) return []
  const own = node.props as Record<string, unknown>
  return [...(name in own ? [own[name]] : []), ...props(own.children, name)]
}

describe('pages hand the permissions on', () => {
  let tdb: TestDb
  const sessions: Record<string, { tenantId: string; userId: string }> = {}

  const sql = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    const [tenant] = await sql<{ id: string }>(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ('walk', 'walk', 'walk', 'US', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
    )
    for (const role of ['OWNER', 'VIEWER', 'FINANCE']) {
      const [user] = await sql<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`${role}@walk.test`])
      await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [tenant?.id, user?.id, role])
      sessions[role] = { tenantId: tenant?.id ?? '', userId: user?.id ?? '' }
    }
    await sql(`INSERT INTO product (tenant_id, slug, name_zh) VALUES ($1, 'lamp', 'Lamp')`, [tenant?.id])
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  const page = async (role: string, render: (args: { searchParams: Promise<Record<string, string>> }) => Promise<unknown>, params = {}) => {
    ctx.session = sessions[role] ?? null
    return render({ searchParams: Promise.resolve(params) })
  }

  it.each([
    ['OWNER', true, true],
    ['VIEWER', false, false],
    ['FINANCE', false, true],
  ])('inquiries as %s', async (role, reply, quote) => {
    const tree = await page(role, InquiriesPage)
    // the phone list and the desktop workbench
    expect(props(tree, 'canReply')).toEqual([reply, reply])
    expect(props(tree, 'canCreateQuote')).toEqual([quote])
    const detail = await InquiryDetailPage({ params: Promise.resolve({ inquiryId: '00000000-0000-4000-8000-000000000001' }) })
    expect(props(detail, 'canReply')).toEqual([reply])
  })

  it.each([
    ['OWNER', true],
    ['VIEWER', false],
  ])('phone quotes and products as %s', async (role, may) => {
    const quotes = await page(role, MobileQuotesPage)
    expect(props(quotes, 'canCreate')).toEqual([may])
    expect(props(quotes, 'canApprove')).toEqual([may])
    expect(props(await page(role, MobileProductsPage, { state: 'empty' }), 'canWrite')).toEqual([may])
  })
})
