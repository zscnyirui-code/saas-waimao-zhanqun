// Batch 29, lane N: the pages, the pre-publish check, /settings and the reply draft name a Chinese-registered company
// by the names its merchant gave. Real handlers, real migrations (PGlite), real publish and storefront worker.
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'
import { createStorefrontWorker } from '../../storefront-worker/src/index.ts'
import { BrandProfileWorkbench } from '../src/app/content/brand/brand-profile-workbench'
import { resolveBrandReviewFromPatch } from '../src/app/content/brand/brand-visibility-model'
import { publishReleaseAction } from '../src/app/editor/actions'
import PreflightPage from '../src/app/onboarding/preflight/page'
import { saveBrandProfile } from '../src/server/company-profile-settings'
import { configureStorefrontPublishTarget } from '../src/server/editor-publish'
import { generateMerchantInquiryBilingualDraft } from '../src/server/inquiry-bilingual-draft'
import { getDefaultStorefrontPublishBundle } from '../src/server/merchant-site-compile'
import { generateOnboardingDraft } from '../src/server/onboarding-generate'
import { loadHomeDraft } from '../src/server/pages'
import { loadSettingsOverview } from '../src/server/settings-overview'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession, requireSession: currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: async () => false }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getRequestConfig: (config: unknown) => config }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/app/onboarding/preflight/preflight-done-workbench', () => ({ OnboardingPreflightDoneWorkbench: () => null }))

const CHINESE = '宁波钴光照明有限公司'
const BRAND = 'Cobalt Lighting'
const LEGAL_EN = 'Ningbo Cobalt Lighting Co., Ltd.'

type Seller = { tenantId: string; userId: string; siteId: string; host: string }

let fx: TestDb
let db: Db
let root = ''
let stepMs = Date.parse('2026-12-20T10:00:00.000Z')
let worker: ReturnType<typeof createStorefrontWorker>
let runtime: ReturnType<typeof createPlatformBackendRuntime>
let existing: Seller

const sql = <T = Record<string, unknown>>(text: string, params: unknown[] = [], as?: Seller) =>
  fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    if (as) await tx.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [as.tenantId, as.userId])
    return (await tx.query<T>(text, params)).rows
  })
const owner = (s: Seller) => ({ tenantId: s.tenantId, userId: s.userId })

async function seller(slug: string, brand?: string): Promise<Seller> {
  const s = { tenantId: randomUUID(), userId: randomUUID(), siteId: randomUUID(), host: '' }
  s.host = runtime.siteEngine.allocatePlatformSubdomain(s.tenantId, slug)
  await sql(
    `INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $2, $3, $3, 'CN', 'lighting', '1.0', 'ACTIVE')`,
    [s.tenantId, slug, CHINESE],
  )
  await sql('INSERT INTO user_account(id, email, display_name) VALUES ($1, $2, $3)', [s.userId, `${s.userId}@cobalt.test`, 'Owner'])
  await sql("INSERT INTO membership(tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [s.tenantId, s.userId])
  await sql("INSERT INTO site(id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en'])", [s.siteId, s.tenantId])
  await sql("INSERT INTO edge_route(hostname, tenant_id, site_id, release_id, site_status) VALUES ($1, $2, $3, NULL, 'SUBDOMAIN_ONLY')", [
    s.host,
    s.tenantId,
    s.siteId,
  ])
  if (brand) await sql('INSERT INTO company_profile(tenant_id, short_names) VALUES ($1, $2::jsonb)', [s.tenantId, JSON.stringify({ en: brand })])
  await generateOnboardingDraft(db, owner(s), { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-studio', locale: 'en' })
  return s
}

async function publishedHome(s: Seller) {
  stepMs += 60_000
  currentSession.mockResolvedValue(owner(s))
  const home = await loadHomeDraft(db, owner(s), 'en')
  if (home.status !== 'ok' || !home.page) throw new Error('no home draft')
  const receipt = await publishReleaseAction(home.page, 'en')
  if (!receipt.ok) throw new Error(`publish failed: ${JSON.stringify(receipt)}`)
  const html = await (await worker.fetch(new Request(`https://${s.host}/`))).text()
  return { h1: html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1] ?? '', title: html.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? '' }
}

const headline = async (s: Seller, route: string) =>
  (
    await sql<{ h: string }>(
      `SELECT b->'props'->>'headline' AS h FROM page p, jsonb_array_elements(p.draft_data->'locales'->'en'->'content') b
        WHERE p.tenant_id = $1 AND p.route = $2 AND b->>'type' = 'Hero'`,
      [s.tenantId, route],
    )
  )[0]?.h

const saveNames = (s: Seller, legalName: string, displayName: string, visibility: Record<string, 'public' | 'private'> = {}) =>
  saveBrandProfile(db, owner(s), {
    locale: 'en',
    profile: {
      legalName,
      displayName,
      companyStory: '',
      contactPhone: '',
      contactEmail: '',
      factoryAddress: '',
      primaryColor: '#1d4ed8',
      onPrimaryColor: '#ffffff',
      fonts: { heading: 'system-ui', body: 'system-ui' } as never,
    },
    visibility,
    expectedStoryRevision: null,
  })

const fetchText = async (s: Seller, at: string) => {
  const html = await (await worker.fetch(new Request(`https://${s.host}${at}`))).text()
  return {
    h1: html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1] ?? '',
    title: html.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? '',
    header: html.match(/<header[\s\S]*?<\/header>/)?.[0] ?? '',
  }
}

async function preflight(s: Seller) {
  currentSession.mockResolvedValue(owner(s))
  return renderToStaticMarkup(await PreflightPage())
}

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'b29-names-'))
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
  vi.stubEnv('DATABASE_URL', 'postgres://configured')
  fx = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  db = createEntryDb(fx.appDriver, 'admin')
  getDb.mockResolvedValue(db)
  const now = () => new Date(stepMs)
  runtime = createPlatformBackendRuntime({ now })
  configureStorefrontPublishTarget({
    siteEngine: runtime.siteEngine,
    edgeKv: runtime.adapters.edgeKv,
    now,
    storage: getDefaultStorefrontPublishBundle()?.storage,
  })
  worker = createStorefrontWorker({ runtime, nowMs: () => stepMs })
  existing = await seller('b29-existing')
}, 180_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  configureStorefrontPublishTarget(undefined as never)
  await fx?.close()
  if (root) rmSync(root, { recursive: true, force: true })
})

describe('company name on a Chinese-registered company', () => {
  it('a new site uses the brand name the merchant gave for English pages', async () => {
    const s = await seller('b29-new', BRAND)
    const page = await publishedHome(s)
    expect(page.h1).toContain(BRAND)
    expect(page.title).toContain(BRAND)
    expect(page.title).not.toContain(CHINESE)
  }, 120_000)

  it('the pre-publish check warns about a Chinese-only name on English pages, without blocking', async () => {
    const html = await preflight(existing)
    expect(html).toContain('data-chinese-name')
    expect(html).toContain('href="/settings/profile-brand#company-name-en"')
  })

  it('saving the brand names updates generated headings and titles in the draft and keeps the merchant’s own text', async () => {
    await sql(
      `UPDATE page SET draft_data = jsonb_set(draft_data, '{locales,en,content,0,props,headline}', to_jsonb($2::text)), draft_version = draft_version + 1
        WHERE tenant_id = $1 AND route = '/company'`,
      [existing.tenantId, `Why ${CHINESE} builds its own drivers`],
    )
    const before = await publishedHome(existing)
    expect(before.h1).toContain(CHINESE)

    const saved = await saveNames(existing, LEGAL_EN, BRAND)
    expect(saved.updatedDraftTexts).toBeGreaterThan(0)
    const notice = renderToStaticMarkup(createElement(BrandProfileWorkbench, { locale: 'en', initialReviewState: resolveBrandReviewFromPatch(200, saved) }))
    expect(notice).toContain(`updated to the new company name: ${saved.updatedDraftTexts}. They go public at your next publish.`)
    expect((await saveNames(existing, LEGAL_EN, BRAND)).updatedDraftTexts).toBe(0)
    expect(await headline(existing, '/')).toBe(BRAND)
    expect(await headline(existing, '/company')).toBe(`Why ${CHINESE} builds its own drivers`)
    // the live page changes only on the next publish
    expect((await (await worker.fetch(new Request(`https://${existing.host}/`))).text()).match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1]).toContain(CHINESE)

    const after = await publishedHome(existing)
    expect(after.h1).toContain(BRAND)
    expect(after.title).toContain(BRAND)
    expect(after.title).not.toContain(CHINESE)
    expect(await preflight(existing)).not.toContain('data-chinese-name')
  }, 120_000)

  it('a saved name reaches /company too, and an English legal name alone rules header, title and heading', async () => {
    const s = await seller('b29-legal-only')
    await publishedHome(s)
    expect((await fetchText(s, '/company')).h1).toContain(CHINESE)
    await saveNames(s, LEGAL_EN, '')
    await publishedHome(s)
    for (const at of ['/', '/company']) {
      const page = await fetchText(s, at)
      expect(page.h1, at).toContain(LEGAL_EN)
      expect(page.title, at).toContain(LEGAL_EN)
      expect(page.header, at).toContain(LEGAL_EN)
      expect(page.title, at).not.toContain(CHINESE)
    }
  }, 120_000)

  it('a name made private leaves the headings and titles it was written into', async () => {
    const s = await seller('b29-private')
    await saveNames(s, LEGAL_EN, BRAND)
    expect((await publishedHome(s)).h1).toContain(BRAND)
    expect((await saveNames(s, LEGAL_EN, BRAND, { companyName: 'private' })).updatedDraftTexts).toBeGreaterThan(0)
    await publishedHome(s)
    for (const at of ['/', '/company']) {
      const html = await (await worker.fetch(new Request(`https://${s.host}${at}`))).text()
      expect(html, at).not.toContain(BRAND)
      expect(html, at).not.toContain(LEGAL_EN)
    }
  }, 120_000)

  it('/settings shows the English legal name as the English name', async () => {
    const overview = await loadSettingsOverview(db, owner(existing) as never)
    expect(overview.company?.nameEn).toBe(LEGAL_EN)
    expect(overview.company?.nameZh).toBe(CHINESE)
    const untouched = await seller('b29-unnamed')
    expect((await loadSettingsOverview(db, owner(untouched) as never)).company?.nameEn).toBe('')
  }, 120_000)

  it('the English reply draft uses labels, units and the brand name of its language', async () => {
    const product = randomUUID()
    const inquiry = randomUUID()
    await sql(`INSERT INTO product (id, tenant_id, model_no, name_zh, slug) VALUES ($1, $2, 'TL-20', '轨道灯', 'tl-20')`, [product, existing.tenantId])
    for (const [key, value] of [
      ['moq', { t: 'number', n: 100, unit: '件' }],
      ['cri_ra', { t: 'number', n: 90 }],
      ['color_temperature_cct', { t: 'text', text: '4000K 暖白' }],
    ] as const) {
      await sql(
        `INSERT INTO fact (tenant_id, subject_type, subject_id, attribute_key, value, origin, status, confirmed_by, confirmed_at)
         VALUES ($1, 'PRODUCT', $2, $3, $4::jsonb, 'OWNER_INPUT', 'CONFIRMED', $5, now())`,
        [existing.tenantId, product, key, JSON.stringify(value), existing.userId],
        existing,
      )
    }
    await sql(
      `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_email, message, viewed_product_ids, intake_signals, idempotency_key, buyer_country)
       VALUES ($1, $2, 'WEB_FORM', 'Lars', 'lars@buyer.example.test', 'Price for 500 pcs please', ARRAY[$3]::uuid[], '{"entryKind":"CONTACT_FORM"}', $4, 'NO')`,
      [inquiry, existing.tenantId, product, `b29-${inquiry}`],
    )
    const { draft } = await generateMerchantInquiryBilingualDraft(db, owner(existing) as never, inquiry, { language: 'en', translationLocale: 'zh-CN' })
    expect(draft.body).toContain('Minimum Order Quantity (MOQ): 100 pcs')
    expect(draft.body).toContain('Color Rendering Index (CRI): 90')
    // no translation for the value: the merchant's confirmed text stays
    expect(draft.body).toContain('Color Temperature (CCT): 4000K 暖白')
    expect(draft.body).toContain(`Best regards,\n${BRAND}`)
    expect(draft.body).not.toContain(CHINESE)
  })
})
