// C6-11: before publishing, the release page shows what changed since the last publish.
// Contract for the page: a section marked data-release-changes that names each changed page by its address.
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Db } from '@platform/db'
import type { PageData } from '@platform/sitespec'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

import { POST as postRelease } from '@/app/api/releases/route'
import SiteReleasesPage from '@/app/site/releases/page'
import { resetDefaultStorefrontPublishBundle } from '@/server/editor-publish'
import { createHomeDraft, saveDraft } from '@/server/pages'

const ORIGIN = 'https://admin.neutral-host.test'

interface Shop {
  readonly tenantId: string
  readonly userId: string
  readonly homeId: string
}

const page = (headline: string): PageData => ({
  root: { props: { title: headline, description: `${headline} description` } },
  content: [
    { type: 'Hero', props: { id: 'hero-1', _v: 1, headline, subheadline: 'OEM supply', media: { kind: 'none' }, align: 'start' } },
    {
      type: 'InquiryForm',
      props: {
        id: 'form-1',
        _v: 1,
        title: 'Request a quotation',
        extraFields: ['company', 'country'],
        submitLabel: 'Send RFQ',
        consentText: 'We use your contact details solely to reply to this inquiry.',
        successMessage: 'Thank you. We will reply soon.',
      },
    },
  ],
})

describe('change summary on the release page', () => {
  let tdb: TestDb
  let db: Db
  let staticRoot = ''

  const sql = <T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<T[]> =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, [...params])).rows
    })
  const insert = async (text: string, params: readonly unknown[]) => String((await sql<{ id: string }>(`${text} RETURNING id::text AS id`, params))[0]?.id)
  const signIn = (shop: Shop) => mocks.session.mockResolvedValue({ tenantId: shop.tenantId, userId: shop.userId })

  async function openShop(slug: string, customRoute: string): Promise<Shop> {
    const tenantId = await insert(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1, $1, 'DE', 'lighting', '1.0', 'ACTIVE')`,
      [slug],
    )
    const userId = await insert('INSERT INTO user_account (email, display_name) VALUES ($1, $2)', [`owner@${slug}.test`, slug])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')", [tenantId, userId])
    const siteId = await insert("INSERT INTO site (tenant_id, default_locale, locales, status) VALUES ($1::uuid, 'en', ARRAY['en'], 'DRAFT')", [tenantId])
    await sql("INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status) VALUES ($1, $2::uuid, $3::uuid, NULL, 'SUBDOMAIN_ONLY')", [
      `${slug}.sites.neutral-host.test`,
      tenantId,
      siteId,
    ])
    const { pageId } = await createHomeDraft(db, { tenantId, userId }, siteId, 'en', page(`${slug} home`))
    await sql("INSERT INTO page (tenant_id, site_id, route, page_type, draft_data, draft_version) VALUES ($1::uuid, $2::uuid, $3, 'CUSTOM', $4::jsonb, 1)", [
      tenantId,
      siteId,
      customRoute,
      JSON.stringify({ schemaVersion: 1, locales: { en: page(`${slug} custom`) } }),
    ])
    return { tenantId, userId, homeId: pageId }
  }

  /** The text of the change summary; null when the page has no such section. */
  async function summary(): Promise<string | null> {
    const html = renderToStaticMarkup(await SiteReleasesPage())
    const start = /<(\w+)[^>]*\sdata-release-changes(?:="[^"]*")?[^>]*>/.exec(html)
    if (!start) return null
    const tag = start[1] as string
    let depth = 0
    const tags = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'g')
    tags.lastIndex = start.index
    for (let m = tags.exec(html); m; m = tags.exec(html)) {
      depth += m[1] ? -1 : 1
      if (depth === 0) return html.slice(start.index, m.index).replace(/<[^>]+>/g, ' ')
    }
    throw new Error('change summary section is not closed')
  }
  const publish = async () => {
    const res = await postRelease(
      new Request(`${ORIGIN}/api/releases`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ locale: 'en' }),
      }),
    )
    expect(res.status).toBe(200)
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    mocks.getDb.mockResolvedValue(db)
    staticRoot = await mkdtemp(path.join(os.tmpdir(), 'change-summary-static-'))
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('DATABASE_URL', 'postgres://unused.invalid/none')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', staticRoot)
    vi.stubEnv('SESSION_SECRET', 'test-only-release-secret-0123456789')
    resetDefaultStorefrontPublishBundle()
  }, 120_000)
  afterAll(async () => {
    resetDefaultStorefrontPublishBundle()
    vi.unstubAllEnvs()
    await tdb?.close()
    if (staticRoot) await rm(staticRoot, { recursive: true, force: true })
  })

  it('lists exactly the pages edited since the last publish, for this workspace only, and empties after publishing', async () => {
    const other = await openShop('changes-other', '/p/other-private-page')
    signIn(other)
    await publish()

    const shop = await openShop('changes-shop', '/p/factory-tour')
    signIn(shop)
    await publish()
    const clean = await summary()
    expect(clean).not.toBeNull()
    expect(clean).not.toContain('/p/factory-tour')

    // the other workspace edits its page: nothing appears here
    await sql("UPDATE page SET draft_version = draft_version + 1, updated_at = now() WHERE tenant_id = $1::uuid AND route = '/p/other-private-page'", [
      other.tenantId,
    ])
    await sql("UPDATE page SET draft_version = draft_version + 1, updated_at = now() WHERE tenant_id = $1::uuid AND route = '/p/factory-tour'", [shop.tenantId])
    const edited = await summary()
    expect(edited).toContain('/p/factory-tour')
    expect(edited).not.toContain('/p/other-private-page')

    signIn(other)
    const theirs = await summary()
    expect(theirs).toContain('/p/other-private-page')
    expect(theirs).not.toContain('/p/factory-tour')

    signIn(shop)
    await publish()
    expect(await summary()).not.toContain('/p/factory-tour')
  }, 180_000)

  it('an edit made through the editor shows up', async () => {
    const shop = await openShop('changes-editor', '/p/untouched')
    signIn(shop)
    await publish()
    const saved = await saveDraft(
      db,
      { tenantId: shop.tenantId, userId: shop.userId },
      {
        pageId: shop.homeId,
        locale: 'en',
        baseVersion: 1,
        data: page('A new headline'),
        requiredBlockIds: [],
      },
    )
    expect(saved).toEqual({ ok: true, draftVersion: 2 })
    const text = await summary()
    expect(text).toMatch(/(^|\s)\/(\s|$)/)
    expect(text).not.toContain('/p/untouched')
  }, 180_000)
})
