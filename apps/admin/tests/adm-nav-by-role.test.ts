// 00-共用规范.md 5.2: each role's navigation shows only what it may at least read; role_grant grants count.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))

import { DESKTOP_NAV, MOBILE_NAV, type NavItem } from '@/components/nav'
import { NavAccessProvider, NavGate, useVisibleNav } from '@/components/nav-access'
import { hiddenNavHrefs } from '@/server/nav-access'

const ALL = [
  ...['/', '/inquiries', '/live-chat', '/customers', '/quotes'],
  ...['/site', '/site/pages/live', '/site/theme', '/site/domains', '/site/releases', '/products', '/facts', '/assets'],
  ...['/marketing', '/marketing/accounts', '/marketing/plans', '/marketing/posts', '/marketing/grants'],
  ...['/automation', '/analytics', '/wallet', '/settings'],
]
const CONTENT_SIDE = ['/site', '/site/pages/live', '/site/theme', '/products', '/facts', '/assets']
const SELLING = ['/inquiries', '/live-chat', '/customers']
const EXPECTED: Record<string, { desktop: string[]; mobile: string[] }> = {
  OWNER: { desktop: ALL, mobile: ['/', '/inquiries', '/site', '/marketing', '/more'] },
  ADMIN: { desktop: ALL, mobile: ['/', '/inquiries', '/site', '/marketing', '/more'] },
  EDITOR: {
    desktop: ['/', ...CONTENT_SIDE, '/marketing', '/marketing/plans', '/marketing/posts', '/automation', '/analytics', '/settings'],
    mobile: ['/', '/site', '/marketing', '/more'],
  },
  SALES: {
    desktop: ['/', ...SELLING, '/quotes', '/products', '/assets', '/automation', '/analytics', '/settings'],
    mobile: ['/', '/inquiries', '/more'],
  },
  FINANCE: { desktop: ['/', ...SELLING, '/quotes', '/analytics', '/wallet', '/settings'], mobile: ['/', '/inquiries', '/more'] },
  VIEWER: { desktop: ['/', ...SELLING, ...CONTENT_SIDE, '/analytics', '/settings'], mobile: ['/', '/inquiries', '/site', '/more'] },
}

function Probe({ items }: { items: NavItem[] }) {
  const hrefs = useVisibleNav(items).flatMap((item) => [item.href, ...(item.children ?? []).map((child) => child.href)])
  return h('p', null, hrefs.join(' '))
}
const shown = (items: NavItem[], hidden: string[]) =>
  renderToStaticMarkup(h(NavAccessProvider, { hidden }, h(Probe, { items })))
    .replace(/<\/?p>/g, '')
    .split(' ')
    .sort()

describe('navigation by role', () => {
  let tdb: TestDb
  let tenantId = ''
  const people = new Map<string, { tenantId: string; userId: string; membershipId: string }>()

  async function sql<T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<T[]> {
    return tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, [...params])).rows
    })
  }
  const hiddenFor = (role: string) => {
    const who = people.get(role)
    if (!who) throw new Error(role)
    return hiddenNavHrefs(who as never)
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    vi.stubEnv('DATABASE_URL', 'postgres://unused')
    const [t] = await sql<{ id: string }>(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ('navco', 'navco', 'navco', 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
    )
    tenantId = t?.id ?? ''
    for (const role of Object.keys(EXPECTED)) {
      const [u] = await sql<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`${role}@navco.test`])
      const [m] = await sql<{ id: string }>("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE') RETURNING id", [
        tenantId,
        u?.id,
        role,
      ])
      people.set(role, { tenantId, userId: u?.id ?? '', membershipId: m?.id ?? '' })
    }
  }, 90_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb.close()
  })

  it.each(Object.keys(EXPECTED))('%s sees its own entries in the sidebar, phone bar and palette list', async (role) => {
    const hidden = await hiddenFor(role)
    // The help center is open to every role; it is listed here only once the navigation carries it
    const help = DESKTOP_NAV.some((item) => item.children?.some((child) => child.href === '/help')) ? ['/help'] : []
    expect(shown(DESKTOP_NAV, hidden)).toEqual([...(EXPECTED[role]?.desktop ?? []), ...help].sort())
    expect(shown(MOBILE_NAV, hidden)).toEqual([...(EXPECTED[role]?.mobile ?? [])].sort())
  })

  it('an editor granted publishing sees releases until the grant is revoked', async () => {
    const editor = people.get('EDITOR')
    const gate = async () =>
      renderToStaticMarkup(h(NavAccessProvider, { hidden: await hiddenFor('EDITOR') }, h(NavGate, { href: '/site/releases' }, 'releases')))
    expect(await gate()).toBe('')
    await sql("INSERT INTO role_grant (tenant_id, membership_id, permission, granted_by) VALUES ($1, $2, 'site.publish', $3)", [
      tenantId,
      editor?.membershipId,
      people.get('OWNER')?.userId,
    ])
    expect(await gate()).toBe('releases')
    await sql('UPDATE role_grant SET revoked_at = now(), revoked_by = granted_by WHERE membership_id = $1', [editor?.membershipId])
    expect(await gate()).toBe('')
  })
})
