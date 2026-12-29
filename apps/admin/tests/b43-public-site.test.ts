// Batch 43: what a new merchant's public company and contact pages state.
import { randomUUID } from 'node:crypto'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: unknown }) => children }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import OnboardingPreflightPage from '@/app/onboarding/preflight/page'
import { runPublishRelease } from '@/server/editor-publish'
import type { StorefrontPublishTarget } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { loadHomeDraft } from '@/server/pages'

type Shop = { tenantId: string; userId: string; slug: string }

let tdb: TestDb
let db: ReturnType<typeof createEntryDb>

const asPlatform = <T>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })

const openShop = async (slug: string): Promise<Shop> => {
  const shop = { tenantId: randomUUID(), userId: randomUUID(), slug }
  await asPlatform(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $2::text, $2::text || ' Lighting', $2::text, 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [shop.tenantId, slug],
  )
  await asPlatform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [shop.userId, `owner@${slug}.test`])
  await asPlatform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [shop.tenantId, shop.userId])
  await asPlatform('INSERT INTO company_profile (tenant_id) VALUES ($1)', [shop.tenantId])
  return shop
}
const generate = (shop: Shop) => generateOnboardingDraft(db, shop, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })

const captured = () => {
  const files = new Map<string, string>()
  const target = {
    siteEngine: {
      validatePlatformSubdomain: (label: string) => ({ allowed: true, normalizedLabel: label }),
      allocatePlatformSubdomain: (_tenantId: string, label: string) => `${label}.sites.neutral-host.test`,
      publishStaticRelease: async (input: { tenantId: string; releaseId: string; files: Record<string, { content: unknown }> }) => {
        for (const [path, file] of Object.entries(input.files)) files.set(path, String(file.content))
        return { storagePrefix: `releases/${input.tenantId}/${input.releaseId}` }
      },
    },
  } as unknown as StorefrontPublishTarget
  return { files, target }
}

const publishHome = async (shop: Shop) => {
  env.session = shop
  const draft = await loadHomeDraft(db, shop, 'en')
  if (draft.status !== 'ok' || !draft.page) throw new Error('no home draft')
  const { files, target } = captured()
  const result = await runPublishRelease(draft.page, 'en', {
    target: { siteId: draft.siteId, pageId: draft.pageId, expectedDraftVersion: draft.draftVersion },
    storefrontTarget: target,
  })
  expect(result).toMatchObject({ ok: true, status: 'LIVE' })
  return files
}

beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  env.getDb.mockResolvedValue(db)
}, 120_000)
afterAll(async () => {
  await tdb?.close()
})

describe('b43: the company and contact pages of a new merchant', () => {
  it('state the confirmed company facts and the contacts the merchant made public, and nothing private', async () => {
    const shop = await openShop('contact-shop')
    env.session = shop
    await generate(shop)
    // confirmed after the draft was generated, as saving the company card does
    await db.asTenant({ ...shop, actor: 'MEMBER' }, (tx) =>
      tx.query(
        `INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin, status, confirmed_by, confirmed_at)
       VALUES ($1, 'COMPANY', 'employee_count', '{"t":"number","n":347}', 'OWNER_INPUT', 'CONFIRMED', $2, now())`,
        [shop.tenantId, shop.userId],
      ),
    )
    await asPlatform(`UPDATE company_profile SET registered_address = '9 Registry Road', contacts = $2::jsonb WHERE tenant_id = $1`, [
      shop.tenantId,
      JSON.stringify({ email: { value: 'sales@neutral-host.test', public: true }, phone: { value: '+6560000000', public: false } }),
    ])

    const files = await publishHome(shop)
    for (const path of ['company/index.html', 'contact/index.html']) {
      const html = files.get(path) ?? ''
      expect(html, path).toContain('sales@neutral-host.test')
      expect(html, path).not.toContain('+6560000000')
      expect(html, path).not.toContain('9 Registry Road')
    }
    expect(files.get('company/index.html')).toContain('347')
  }, 90_000)
})

describe('b43: the publish check', () => {
  const publishCheck = async (shop: Shop) => {
    env.session = shop
    return renderToStaticMarkup(await OnboardingPreflightPage())
  }

  it('names the contacts and company facts the public site lacks, with where to enter them', async () => {
    const shop = await openShop('gap-shop')
    const html = await publishCheck(shop)
    for (const gap of ['contact', 'address', 'companyFacts']) expect(html).toContain(`data-public-site-gap="${gap}"`)
    expect(html).toContain('href="/content/brand"')
    expect(html).toContain('href="/settings/profile-brand"')

    await asPlatform('UPDATE company_profile SET contacts = $2::jsonb WHERE tenant_id = $1', [
      shop.tenantId,
      JSON.stringify({ email: { value: 'a@neutral-host.test', public: true }, address: { value: '1 Road', public: false } }),
    ])
    const after = await publishCheck(shop)
    expect(after).not.toContain('data-public-site-gap="contact"')
    expect(after).toContain('data-public-site-gap="address"')
  }, 60_000)
})
