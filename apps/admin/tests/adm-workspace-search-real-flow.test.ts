// Page item #86 /search/command-palette: real records through the real `admin` database entry, handlers and page model.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`)
  },
}))

import { GET as search } from '@/app/api/merchant/search/route'
import { resolveRemoteSearchHttp, sanitizeInternalHref } from '@/app/search/command-palette/command-palette-model'
import { GET as open } from '@/app/search/command-palette/open/[kind]/[ref]/route'
import { readMemberRole } from '@/server/merchant-search'

const ORIGIN = 'https://admin.neutral-host.test'

describe('#86 workspace search', () => {
  let tdb: TestDb
  const people: Record<string, { tenantId: string; userId: string }> = {}
  const ids: Record<string, string> = {}

  const find = async (who: string, q: string) => {
    ctx.session = people[who] ?? null
    const res = await search(new Request(`${ORIGIN}/api/merchant/search?q=${encodeURIComponent(q)}`))
    const shown = resolveRemoteSearchHttp(res.status, await res.json(), { locale: 'en', query: q, role: 'VIEWER' })
    expect(shown.status).toBe('ready')
    return shown.items
  }
  const titles = async (who: string, q: string) => (await find(who, q)).map((i) => i.title).sort()
  const target = async (who: string, href: string) => {
    ctx.session = people[who] ?? null
    const [kind = '', ref = ''] = href.split('/').slice(-2)
    return open(new Request(ORIGIN + href), { params: Promise.resolve({ kind, ref }) }).then(
      () => 'no redirect',
      (e: Error) => e.message,
    )
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const one = async (sql: string, params: unknown[]) => (await tx.query<{ id: string }>(`${sql} RETURNING id`, params)).rows[0]?.id ?? ''
      for (const slug of ['acme', 'other']) {
        const tenantId = await one(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status, sales_sees_own_inquiries_only)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE', true)`,
          [slug],
        )
        for (const role of ['OWNER', 'SALES', 'VIEWER']) {
          const userId = await one('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${role.toLowerCase()}@${slug}.test`])
          await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, userId, role])
          people[`${slug}:${role}`] = { tenantId, userId }
        }
        const company = await one("INSERT INTO company (tenant_id, name) VALUES ($1, 'Nordlicht GmbH')", [tenantId])
        const contact = await one('INSERT INTO contact (tenant_id, company_id, name, email) VALUES ($1, $2, $3, $4)', [
          tenantId,
          company,
          `Anna Berg ${slug}`,
          `anna@${slug}.example`,
        ])
        ids[`${slug}:contact`] = contact
        ids[`${slug}:inquiry`] = await one(
          "INSERT INTO inquiry (tenant_id, channel, buyer_name, buyer_company, buyer_email, subject, message) VALUES ($1, 'WEB_FORM', 'Anna Berg', 'Nordlicht GmbH', $2, $3, 'Please quote 500 pcs')",
          [tenantId, `anna@${slug}.example`, `Downlight order ${slug}`],
        )
        ids[`${slug}:product`] = await one("INSERT INTO product (tenant_id, name_zh, sku, slug) VALUES ($1, $2, 'DL-100%', 'downlight')", [
          tenantId,
          `Downlight ${slug}`,
        ])
        ids[`${slug}:quote`] = await one("INSERT INTO quote (tenant_id, kind, currency, contact_id) VALUES ($1, 'QUOTE', 'USD', $2)", [tenantId, contact])
      }
    })
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it("finds the merchant's own products, customers, inquiries and quotes and nobody else's", async () => {
    expect(await titles('acme:OWNER', 'nordlicht')).toEqual(['Anna Berg acme', 'Downlight order acme', 'Draft quote'])
    expect(await titles('acme:OWNER', 'downlight')).toEqual(['Downlight acme', 'Downlight order acme'])
    expect(await titles('other:OWNER', 'downlight')).toEqual(['Downlight order other', 'Downlight other'])
    expect(await titles('acme:OWNER', 'other')).toEqual([])
    expect(await titles('acme:OWNER', 'no such thing')).toEqual([])
    expect(await titles('acme:OWNER', '0%')).toEqual(['Downlight acme'])
    expect(await titles('acme:OWNER', '%')).toEqual(['Downlight acme'])
  })

  it('opens the matching page and never leads to another merchant', async () => {
    const hits = await find('acme:OWNER', 'nordlicht')
    const href = (title: string) => {
      const value = hits.find((h) => h.title === title)?.href ?? ''
      expect(sanitizeInternalHref(value)).toBe(value)
      return value
    }
    expect(await target('acme:OWNER', href('Downlight order acme'))).toBe(`redirect:/inquiries/${ids['acme:inquiry']}`)
    expect(await target('acme:OWNER', href('Draft quote'))).toBe(`redirect:/quotes/editor/${ids['acme:quote']}`)
    expect(await target('acme:OWNER', href('Anna Berg acme'))).toBe('redirect:/customers/directory?company=Anna%20Berg%20acme')
    expect(await target('other:OWNER', href('Anna Berg acme'))).toBe('redirect:/customers/directory')
    expect(await target('acme:OWNER', '/search/command-palette/open/inquiry/evil')).toBe('redirect:/search/command-palette')
    const product = (await find('acme:OWNER', 'DL-100'))[0]
    expect([product?.href, product?.displayPath]).toEqual([`/products#product-${ids['acme:product']?.replaceAll('-', '')}`, '/products'])
  })

  it('follows the same limits as the lists for sales and read-only members', async () => {
    const before = await titles('acme:SALES', 'anna')
    expect(before).not.toContain('Downlight order acme')
    expect(before).not.toContain('Anna Berg acme')
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query('UPDATE inquiry SET assignee_id = $1 WHERE id = $2', [people['acme:SALES']?.userId, ids['acme:inquiry']])
    })
    expect(await titles('acme:SALES', 'anna')).toContain('Downlight order acme')
    expect(await titles('acme:OWNER', 'anna@acme')).toEqual(['Anna Berg acme', 'Downlight order acme'])
    expect(await titles('acme:VIEWER', 'anna@acme')).toEqual([])
    expect(await readMemberRole(await ctx.getDb(), people['acme:VIEWER'] as { tenantId: string; userId: string })).toBe('VIEWER')
  })

  it('refuses signed-out and empty searches', async () => {
    ctx.session = null
    expect((await search(new Request(`${ORIGIN}/api/merchant/search?q=a`))).status).toBe(401)
    ctx.session = people['acme:OWNER'] ?? null
    expect((await search(new Request(`${ORIGIN}/api/merchant/search?q=%20`))).status).toBe(400)
  })
})
