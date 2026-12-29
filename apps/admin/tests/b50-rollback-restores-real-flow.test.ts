// Batch 50: what the sentence beside "Roll back" says is what a rollback does. Real publish, rollback and storefront
// worker: page text of the old version returns, contact details are read as they are now, drafts are not touched.
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'
import { createStorefrontWorker } from '../../storefront-worker/src/index.ts'
import { publishReleaseAction } from '../src/app/editor/actions'
import { configureStorefrontPublishTarget } from '../src/server/editor-publish'
import { getDefaultStorefrontPublishBundle } from '../src/server/merchant-site-compile'
import { generateOnboardingDraft } from '../src/server/onboarding-generate'
import { loadHomeDraft } from '../src/server/pages'
import { rollbackSiteRelease } from '../src/server/site-releases'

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
    storage: getDefaultStorefrontPublishBundle()?.storage,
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
})
