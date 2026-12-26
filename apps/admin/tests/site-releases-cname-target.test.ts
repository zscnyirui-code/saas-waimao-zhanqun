// @vitest-environment happy-dom
// #122 /site/releases: the CNAME target offered for copying is the one the domains page gives, never a placeholder.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import type { Db } from '../../../packages/db/src/index.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {} }) }))

import { SiteReleasesConsole, type SiteReleasesSnapshotView } from '@/app/site/releases/site-releases-console'
import type { AdminSession } from '@/server/session'
import { listSiteReleasesSnapshot } from '@/server/site-releases'

const PLACEHOLDER = 'trade-platform.example'
const NOT_SET_UP = { en: 'Not set up yet', 'zh-CN': '尚未设置' }
const id = (n: number) => `a1220000-0000-4000-8000-${String(n).padStart(12, '0')}`
const withSite = { tenantId: id(1), userId: id(11) } as AdminSession
const noSite = { tenantId: id(2), userId: id(12) } as AdminSession
let tdb: TestDb
let db: Db

async function open(snapshot: SiteReleasesSnapshotView | null, locale: 'en' | 'zh-CN') {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(h(SiteReleasesConsole, { locale, initialSnapshot: snapshot } as never)))
  return host
}
const copyButton = (host: HTMLElement) => host.querySelector<HTMLButtonElement>('[data-delivery-action="copy-dns"]')

beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const s of [withSite, noSite]) {
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, 'T Ltd', 'T', 'MY', 'appliance', '1.0', 'ACTIVE')`,
        [s.tenantId, `t-${s.tenantId.slice(-4)}`],
      )
      await tx.query("INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'Owner')", [s.userId, `${s.userId}@example.test`])
      await tx.query("INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')", [s.tenantId, s.userId])
    }
    await tx.query("INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en'])", [id(21), withSite.tenantId])
  })
}, 120_000)
afterEach(() => {
  vi.unstubAllEnvs()
  document.body.innerHTML = ''
})
afterAll(() => tdb?.close())

describe('#122 CNAME target on the releases page', () => {
  it.each(['en', 'zh-CN'] as const)('offers the configured target (%s)', async (locale) => {
    vi.stubEnv('PLATFORM_CUSTOM_DOMAIN_CNAME_TARGET', 'shops.residential-agent.com')
    const host = await open(await listSiteReleasesSnapshot(db, withSite), locale)
    expect(host.textContent).toContain('shops.residential-agent.com')
    expect(host.innerHTML).not.toContain(PLACEHOLDER)
    expect(copyButton(host)).not.toBeNull()
  })

  it('uses the host under the platform domain when only that is set, as the domains page does', async () => {
    vi.stubEnv('PLATFORM_CUSTOM_DOMAIN_CNAME_TARGET', undefined)
    vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', 'residential-agent.com')
    expect((await listSiteReleasesSnapshot(db, withSite)).cnameTarget).toBe('edge.residential-agent.com')
  })

  it.each(['en', 'zh-CN'] as const)('says it is not set up and offers nothing to copy without a target (%s)', async (locale) => {
    vi.stubEnv('PLATFORM_CUSTOM_DOMAIN_CNAME_TARGET', undefined)
    vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', undefined)
    for (const session of [withSite, noSite]) {
      const host = await open(await listSiteReleasesSnapshot(db, session), locale)
      if (session === withSite) expect(host.textContent).toContain(NOT_SET_UP[locale])
      expect(host.innerHTML).not.toContain(PLACEHOLDER)
      expect(copyButton(host)).toBeNull()
    }
  })
})
