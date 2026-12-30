// Batch 50: what the sentence beside "Roll back" says is what a rollback does. Real publish, rollback and storefront
// worker: page text of the old version returns, contact details are read as they are now, drafts are not touched.
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createTestDb, type TestDb } from '@platform/db/testing'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'
import { createStorefrontWorker } from '../../storefront-worker/src/index.ts'
import { publishReleaseAction } from '../src/app/editor/actions'
import { toPuckData } from '../src/editor/puck-data'
import { configureStorefrontPublishTarget, runPublishRelease } from '../src/server/editor-publish'
import { saveInquiryDesigner } from '../src/server/inquiry-form-designer'
import { generateOnboardingDraft } from '../src/server/onboarding-generate'
import { loadHomeDraft } from '../src/server/pages'
import { listSiteReleasesSnapshot, rollbackSiteRelease } from '../src/server/site-releases'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession, requireSession: currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getRequestConfig: (config: unknown) => config }))

const CHINESE = '宁波钴光照明有限公司'

type Seller = { tenantId: string; userId: string; siteId: string; host: string }

let fx: TestDb
let db: Db
let root = ''
let stepMs = Date.parse('2026-12-20T10:00:00.000Z')
let worker: ReturnType<typeof createStorefrontWorker>
let runtime: ReturnType<typeof createPlatformBackendRuntime>

const sql = <T = Record<string, unknown>>(text: string, params: unknown[] = [], as?: Seller) =>
  fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    if (as) await tx.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [as.tenantId, as.userId])
    return (await tx.query<T>(text, params)).rows
  })
const owner = (s: Seller) => ({ tenantId: s.tenantId, userId: s.userId })

async function seller(slug: string): Promise<Seller> {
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
  })
  worker = createStorefrontWorker({ runtime, nowMs: () => stepMs })
}, 180_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  configureStorefrontPublishTarget(undefined as never)
  await fx?.close()
  if (root) rmSync(root, { recursive: true, force: true })
})

const homeHeading = async (s: Seller, text: string) =>
  sql(
    `UPDATE page SET draft_data = jsonb_set(draft_data, '{locales,en,content,0,props,headline}', to_jsonb($2::text)), draft_version = draft_version + 1
      WHERE tenant_id = $1 AND route = '/'`,
    [s.tenantId, text],
  )
const phone = (s: Seller, value: string) =>
  sql(`INSERT INTO company_profile (tenant_id, contacts) VALUES ($1, $2::jsonb) ON CONFLICT (tenant_id) DO UPDATE SET contacts = EXCLUDED.contacts`, [
    s.tenantId,
    JSON.stringify({ phone: { value, public: true } }),
  ])
const releaseId = async (s: Seller) => (await sql<{ id: string }>('SELECT current_release_id AS id FROM site WHERE tenant_id = $1', [s.tenantId]))[0]?.id

describe('batch 50: what a rollback brings back', () => {
  it('returns the old page text, keeps the contact details of today and leaves the draft', async () => {
    const s = await seller('b50-rollback')
    await homeHeading(s, 'Heading of the first version')
    await phone(s, '+8613800000001')
    await publishedHome(s)
    const first = String(await releaseId(s))
    await homeHeading(s, 'Heading of the second version')
    await phone(s, '+8613800000002')
    await publishedHome(s)

    // the screens must know whether menu and languages come back with a version
    expect((await listSiteReleasesSnapshot(db, owner(s))).releases.map((r) => r.recordsSite)).toEqual([true, true])
    stepMs += 60_000
    expect((await rollbackSiteRelease(db, owner(s), first)).ok).toBe(true)
    const html = await (await worker.fetch(new Request(`https://${s.host}/`))).text()
    expect(html).toContain('Heading of the first version')
    expect(html).toContain('+8613800000002')
    expect(html).not.toContain('+8613800000001')
    const [draft] = await sql<{ h: string }>(
      `SELECT draft_data->'locales'->'en'->'content'->0->'props'->>'headline' AS h FROM page WHERE tenant_id = $1 AND route = '/'`,
      [s.tenantId],
    )
    expect(draft?.h).toBe('Heading of the second version')
  }, 180_000)

  // the public intake follows the form settings of today, so the form on the restored pages must too
  it('keeps the inquiry form of today, in the files and in what the release records', async () => {
    const s = await seller('b50-form')
    const form = (company: string, quantity: 'optional' | 'hidden') =>
      saveInquiryDesigner(db, owner(s), s.siteId, {
        fields: (['email', 'name', 'company', 'country', 'phone', 'quantity', 'message'] as const).map((key) => ({
          key,
          visibility: key === 'quantity' ? quantity : 'optional',
          labels: { en: key === 'company' ? company : key, 'zh-CN': key, 'zh-TW': key },
        })),
      })
    await form('Firm V1', 'optional')
    await publishedHome(s)
    const first = String(await releaseId(s))
    await form('Firm V2', 'hidden')
    await publishedHome(s)

    stepMs += 60_000
    expect((await rollbackSiteRelease(db, owner(s), first)).ok).toBe(true)
    const html = await (await worker.fetch(new Request(`https://${s.host}/`))).text()
    expect(html).toContain('Firm V2')
    expect(html).not.toContain('Firm V1')
    expect(html).not.toContain('name="quantity"')
    const [stored] = await sql<{ label: boolean }>(
      `SELECT (v.spec->'site'->'settings'->'inquiryForm')::text LIKE '%Firm V2%' AS label
         FROM site_release r JOIN site_spec_version v ON v.id = r.spec_version_id WHERE r.id = $1`,
      [await releaseId(s)],
    )
    expect(stored?.label).toBe(true)
  }, 180_000)

  // a version that shows a corrected figure cannot go back online: said with the figure's name and page, no ids
  it('names the changed figure and its page when a version can no longer go online', async () => {
    const s = await seller('b50-fact')
    const [fact] = await sql<{ id: string }>(
      `INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin, status, confirmed_by, confirmed_at)
       VALUES ($1, 'COMPANY', 'x_floor_area', '{"t":"text","text":"5000 m2"}', 'OWNER_INPUT', 'CONFIRMED', $2, now()) RETURNING id`,
      [s.tenantId, s.userId],
      s,
    )
    const stats = { type: 'FactoryStats', props: { id: 'b50-stats', _v: 1, items: [{ label: 'Floor area', value: { $fact: fact?.id } }] } }
    await sql(
      `UPDATE page SET draft_data = jsonb_set(draft_data, '{locales,en,content}', (draft_data->'locales'->'en'->'content') || $2::jsonb), draft_version = draft_version + 1
        WHERE tenant_id = $1 AND route = '/'`,
      [s.tenantId, JSON.stringify([stats])],
    )
    await publishedHome(s)
    const first = String(await releaseId(s))
    await sql(
      `UPDATE page SET draft_data = jsonb_set(draft_data, '{locales,en,content}', (draft_data->'locales'->'en'->'content') - -1), draft_version = draft_version + 1
        WHERE tenant_id = $1 AND route = '/'`,
      [s.tenantId],
    )
    await publishedHome(s)
    await sql("UPDATE fact SET status = 'SUPERSEDED' WHERE id = $1", [fact?.id], s)

    for (const [locale, words] of [
      ['en', /floor area.*on the page \/.*changed.*cannot go back online/i],
      ['zh-CN', /页面 \/ .*floor area.*改过.*无法重新上线/i],
    ] as const) {
      stepMs += 60_000
      const outcome = await rollbackSiteRelease(db, owner(s), first, locale)
      if (outcome.ok) throw new Error('expected a blocked rollback')
      const [finding] = outcome.findings
      expect(finding?.message).toMatch(words)
      expect(finding?.message).not.toContain(fact?.id)
      expect(finding).toMatchObject({ code: 'rollback_changed_fact', fixUrl: '/site/pages' })
    }
  }, 180_000)

  // Lamp A with one figure, published; `correct` replaces the figure the way a correction in the facts does
  async function lampWithFigure(s: Seller) {
    const product = async (name: string) => {
      const id = randomUUID()
      const slug = name.toLowerCase().replace(' ', '-')
      await sql(`INSERT INTO product (id, tenant_id, model_no, name_zh, slug, status) VALUES ($1, $2, $3, $3, $4, 'ACTIVE')`, [id, s.tenantId, name, slug])
      await sql(`INSERT INTO product_copy (tenant_id, product_id, locale, title, author_type) VALUES ($1, $2, 'en', $3, 'SYSTEM')`, [s.tenantId, id, name])
      return id
    }
    const figure = async (subject: string, text: string) =>
      (
        await sql<{ id: string }>(
          `INSERT INTO fact (tenant_id, subject_type, subject_id, attribute_key, value, origin, status, confirmed_by, confirmed_at)
           VALUES ($1, 'PRODUCT', $2, 'x_glow', $3::jsonb, 'OWNER_INPUT', 'CONFIRMED', $4, now()) RETURNING id`,
          [s.tenantId, subject, JSON.stringify({ t: 'text', text }), s.userId],
          s,
        )
      )[0]?.id as string
    const lamp = await product('Lamp A')
    const old = await figure(lamp, '900 lm')
    return {
      addLampB: () => product('Lamp B'),
      correct: async (text: string) => {
        await sql("UPDATE fact SET status = 'SUPERSEDED' WHERE id = $1", [old], s)
        await figure(lamp, text)
      },
    }
  }
  const page = async (s: Seller, path: string) => (await worker.fetch(new Request(`https://${s.host}${path}`))).text()

  // product pages are built from today's catalogue, so a corrected product figure holds no version back
  it('goes back past a corrected product figure, and a page published alone afterwards lists the products of today', async () => {
    const s = await seller('b50-product')
    const lamp = await lampWithFigure(s)
    await publishedHome(s)
    const first = String(await releaseId(s))
    expect(await page(s, '/products/lamp-a')).toContain('900 lm')
    await lamp.addLampB()
    await lamp.correct('950 lm')
    await publishedHome(s)

    stepMs += 60_000
    expect(await rollbackSiteRelease(db, owner(s), first)).toMatchObject({ ok: true })
    expect(await page(s, '/products/lamp-a')).toContain('950 lm')

    const offer: PageData = {
      root: { props: { title: 'Offer' } },
      content: [{ type: 'ProductGrid', props: { id: 'b50-grid', _v: 1, source: { kind: 'all' }, limit: 12, columns: 3, showInquiryButton: true } }],
    } as PageData
    const [row] = await sql<{ id: string }>(
      `INSERT INTO page (tenant_id, site_id, route, page_type, draft_data, draft_version) VALUES ($1, $2, '/offer', 'CUSTOM', $3::jsonb, 1) RETURNING id`,
      [s.tenantId, s.siteId, JSON.stringify({ schemaVersion: 1, locales: { en: offer } })],
    )
    stepMs += 60_000
    currentSession.mockResolvedValue(owner(s))
    const alone = await runPublishRelease(toPuckData(offer), 'en', {
      onlyTargetPage: true,
      target: { siteId: s.siteId, pageId: String(row?.id), expectedDraftVersion: 1 },
    })
    expect(alone).toMatchObject({ ok: true })
    const html = await page(s, '/offer')
    expect(html).toContain('Lamp A')
    expect(html).toContain('Lamp B')
  }, 180_000)

  it('says a page with the figure was deleted, and names a figure once for a page in two languages', async () => {
    const s = await seller('b50-deleted')
    await sql(`UPDATE site SET locales = ARRAY['en','zh-CN'], settings = jsonb_set(settings, '{locales}', '["en","zh-CN"]') WHERE tenant_id = $1`, [s.tenantId])
    const [fact] = await sql<{ id: string }>(
      `INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin, status, confirmed_by, confirmed_at)
       VALUES ($1, 'COMPANY', 'x_floor_area', '{"t":"text","text":"5000 m2"}', 'OWNER_INPUT', 'CONFIRMED', $2, now()) RETURNING id`,
      [s.tenantId, s.userId],
      s,
    )
    const doc = (title: string) => ({
      root: { props: { title } },
      content: [{ type: 'FactoryStats', props: { id: 'b50-stats', _v: 1, items: [{ label: title, value: { $fact: fact?.id } }] } }],
    })
    await sql(`INSERT INTO page (tenant_id, site_id, route, page_type, draft_data) VALUES ($1, $2, '/works', 'CUSTOM', $3::jsonb)`, [
      s.tenantId,
      s.siteId,
      JSON.stringify({ schemaVersion: 1, locales: { en: doc('Our works'), 'zh-CN': doc('我们的工厂') } }),
    ])
    await publishedHome(s)
    const first = String(await releaseId(s))
    await sql(`DELETE FROM page WHERE tenant_id = $1 AND route = '/works'`, [s.tenantId])
    await publishedHome(s)
    await sql("UPDATE fact SET status = 'SUPERSEDED' WHERE id = $1", [fact?.id], s)

    stepMs += 60_000
    const outcome = await rollbackSiteRelease(db, owner(s), first)
    if (outcome.ok) throw new Error('expected a blocked rollback')
    expect(outcome.findings.map((f) => f.message)).toEqual([expect.stringContaining('on a page that has been deleted since: Our works')])
  }, 180_000)
})
