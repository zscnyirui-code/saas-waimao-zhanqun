// Page item #13 /content/brand: the per-field "show on website" choice is stored and the published site follows it.
import type { Tx } from '@platform/db'
import { compileStaticSiteRelease } from '@platform/renderer/compiler'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ getDb: vi.fn(), session: { tenantId: '', userId: '' } }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => browser.session, requireSession: async () => browser.session }))

import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { PATCH as saveBrand } from '@/app/api/company/profile/route'
import { loadCompanyProfileForms } from '@/server/company-profile-settings'
import { assembleMerchantSiteSpecFromDb, type StorefrontPublishTarget } from '@/server/merchant-site-compile'

const ORIGIN = 'https://admin.neutral-host.test'
type Shown = Record<string, 'public' | 'private'>
// 1x1 PNG
const LOGO = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const storefrontTarget = { siteEngine: {}, storage: { getObject: async () => ({ body: LOGO, meta: {} }) } } as unknown as StorefrontPublishTarget

describe('published site follows the stored brand field visibility', () => {
  let tdb: TestDb
  const who = {} as Record<'a' | 'b', { tenantId: string; userId: string; siteId: string }>
  const sql = async <T>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })
  const id = async (text: string, params: unknown[]) => (await sql<{ id: string }>(`${text} RETURNING id`, params))[0]?.id ?? ''

  const save = async (member: 'a' | 'b', visibility: Shown) => {
    browser.session = who[member]
    const revision = (await sql<{ r: string }>('SELECT story_revision AS r FROM company_profile WHERE tenant_id = $1', [who[member].tenantId]))[0]?.r
    const res = await saveBrand(
      new Request(`${ORIGIN}/api/company/profile`, {
        method: 'PATCH',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          locale: 'en',
          profile: {
            legalName: `Maker ${member}`,
            displayName: `Maker ${member}`,
            companyStory: '',
            contactPhone: '+86 574 8899 7766',
            contactEmail: `sales-${member}@neutral-host.test`,
            factoryAddress: '1 Factory Lane',
            primaryColor: '#0b4f8a',
            onPrimaryColor: '#ffffff',
            fonts: { heading: 'manrope', body: 'inter' },
          },
          visibility,
          expectedStoryRevision: revision ?? null,
        }),
      }),
    )
    expect(res.status).toBe(200)
  }

  const publishedText = async (member: 'a' | 'b') => {
    const session = who[member]
    const site = await assembleMerchantSiteSpecFromDb({ db: await browser.getDb(), session, siteId: session.siteId, activeLocale: 'en', storefrontTarget })
    const artifact = compileStaticSiteRelease(
      {
        tenantId: session.tenantId,
        releaseId: 'rel-visibility',
        baseUrl: 'https://maker.neutral-host.test',
        trustLevel: 'T1',
        today: '2026-12-24',
        site: site.siteSpec,
        theme: site.theme,
        confirmedFacts: new Map(),
        assets: site.assets,
        buyerPages: site.buyerPages,
      },
      FULL_BLOCK_REGISTRY,
    )
    return Object.entries(artifact.files)
      .filter(([path]) => path.endsWith('.html'))
      .map(([, file]) => String(file.content))
      .join('\n')
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    browser.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    for (const key of ['a', 'b'] as const) {
      const tenantId = await id(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, 'CN', 'lighting', '1.0', 'ACTIVE')`,
        [`maker-${key}`, `Registered Maker ${key} Ltd`],
      )
      const userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`owner-${key}@neutral-host.test`])
      await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [tenantId, userId])
      await sql('INSERT INTO company_profile (tenant_id) VALUES ($1)', [tenantId])
      const db = await browser.getDb()
      await db.asTenant({ tenantId, userId, actor: 'MEMBER' }, (tx: Tx) =>
        tx.query(
          `INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin, status, confirmed_by, confirmed_at)
           VALUES ($1, 'COMPANY', 'founded_year', '{"t":"number","n":1987}', 'OWNER_INPUT', 'CONFIRMED', $2, now())`,
          [tenantId, userId],
        ),
      )
      const assetId = await id(
        `INSERT INTO asset (tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256, width, height)
         VALUES ($1, 'IMAGE', 'UPLOADED', $2, 'image/png', 70, repeat('a', 64), 1, 1)`,
        [tenantId, `brand-logos/${tenantId}/logo.png`],
      )
      await sql('INSERT INTO brand (tenant_id, logo_asset_id) VALUES ($1, $2)', [tenantId, assetId])
      const siteId = await id(`INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en']::text[])`, [tenantId])
      who[key] = { tenantId, userId, siteId }
    }
  })
  afterAll(async () => {
    await tdb?.close()
  })

  it('stores every choice, publishes what is public and leaves out what is private, per tenant', async () => {
    const hidden: Shown = {
      companyName: 'private',
      numericFacts: 'private',
      companyStory: 'private',
      contactPhone: 'private',
      contactEmail: 'public',
      factoryAddress: 'public',
      brandIdentity: 'private',
    }
    await save('a', hidden)
    await save('b', Object.fromEntries(Object.keys(hidden).map((key) => [key, 'public' as const])))

    expect((await loadCompanyProfileForms(await browser.getDb(), who.a))?.visibility).toEqual(hidden)

    const a = await publishedText('a')
    expect(a).toContain('sales-a@neutral-host.test')
    expect(a).toContain('1 Factory Lane')
    expect(a).not.toContain('+8657488997766')
    expect(a).not.toContain('1987')
    expect(a).not.toContain('assets/brand/logo.')
    expect(a).not.toContain('sales-b@neutral-host.test')

    const b = await publishedText('b')
    expect(b).toContain('+8657488997766')
    expect(b).toContain('sales-b@neutral-host.test')
    expect(b).toContain('1987')
    expect(b).toContain('assets/brand/logo.')
    expect(b).toContain('Maker b')
    expect(b).not.toContain('Registered Maker b Ltd')
    expect(b).not.toContain('@maker-b.example')

    await save('a', { ...hidden, contactEmail: 'private', factoryAddress: 'private' })
    const later = await publishedText('a')
    expect(later).not.toContain('sales-a@neutral-host.test')
    expect(later).not.toContain('@maker-a.example')
    expect(later).not.toContain('1 Factory Lane')
  })
})
