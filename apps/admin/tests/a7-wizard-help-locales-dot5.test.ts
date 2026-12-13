// A3-01/02 × A7-01: explicitly pass the saved step to the guides route.
// Progress, publication changes and screenshot references are fixtures, not a UI or content audit.
import { randomUUID } from 'node:crypto'
import type { Queryable } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET } from '../src/app/api/help/guides/route'
import { POST } from '../src/app/api/onboarding/session/route'

const { currentSession, getDb, cookies } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn(), cookies: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('next/headers', () => ({ cookies, headers: vi.fn() }))

const origin = 'https://admin.example.test'
const steps = ['INDUSTRY', 'MARKETS', 'MATERIALS', 'LAYOUT_PARSE', 'ESTIMATE_TOPUP', 'FACTS', 'STYLE', 'PREVIEW', 'NOTIFICATIONS', 'PUBLISH', 'FOLLOW_UP']
const locales = ['zh-CN', 'en'] as const
type Locale = (typeof locales)[number]
const merchants = steps.map((step, i) => ({
  tenantId: randomUUID(),
  userId: randomUUID(),
  progress: { id: randomUUID(), currentStep: step, status: 'IN_PROGRESS', completedSteps: steps.slice(0, i) },
}))
type Merchant = (typeof merchants)[number]

function article(step: string, locale: Locale, revised = false) {
  const slug = step.toLowerCase().replaceAll('_', '-') + (revised ? '-new' : '')
  const title = locale === 'zh-CN' ? '向导帮助：' + step : (revised ? 'Updated guide: ' : 'Guide: ') + step
  const bodyMd = '**' + title + '**\n![' + title + '](/guides/' + locale + '/' + slug + '.png)'
  return { slug, title, bodyMd, publishedAt: revised ? '2025-02-01T00:00:00.000Z' : '2025-01-01T00:00:00.000Z' }
}

async function publish(tx: Queryable, step: string, locale: Locale, revised = false) {
  const item = article(step, locale, revised)
  await tx.query(
    `INSERT INTO help_article(slug,locale,title,body_md,context_keys,kind,status,published_at)
     VALUES ($1,$2,$3,$4,ARRAY[$5]::text[],'GUIDE','PUBLISHED',$6)`,
    [item.slug, locale, item.title, item.bodyMd, 'wizard:' + step, item.publishedAt],
  )
}

async function seed(db: TestDb) {
  await db.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [i, { tenantId, userId, progress }] of merchants.entries()) {
      await tx.query(
        `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
         VALUES ($1,$2,'Fixture','示例','MY','lighting','1.0','ONBOARDING')`,
        [tenantId, 'guide-' + i],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Owner')", [userId, 'guide-' + i + '@example.test'])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [tenantId, userId])
      await tx.query(
        `INSERT INTO onboarding_session(id,tenant_id,current_step,completed_steps,step_data,started_by)
         VALUES ($1,$2,$3,$4::text[],$5::jsonb,$6)`,
        [progress.id, tenantId, progress.currentStep, progress.completedSteps, JSON.stringify({ [progress.currentStep]: { draft: i } }), userId],
      )
      await tx.query(
        `INSERT INTO onboarding_event(tenant_id,session_id,event,step,actor_id)
         VALUES ($1,$2,'STEP_ENTERED',$3,$4)`,
        [tenantId, progress.id, progress.currentStep, userId],
      )
      for (const locale of locales) await publish(tx, progress.currentStep, locale)
    }
  })
}

function snapshot(db: TestDb) {
  return db.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const sessions = await tx.query('SELECT id,current_step,completed_steps,step_data,xmin::text FROM onboarding_session ORDER BY id')
    const events = await tx.query('SELECT id,session_id,event,step FROM onboarding_event ORDER BY id')
    return { sessions: sessions.rows, events: events.rows }
  })
}

async function checkGuides({ tenantId, userId, progress }: Merchant, revised = false) {
  currentSession.mockResolvedValue({ tenantId, userId })
  const opened = await POST(new Request(origin + '/api/onboarding/session', { method: 'POST', headers: { origin } }))
  expect(opened.status).toBe(200)
  const body = await opened.json()
  expect(body).toEqual({ session: progress })
  const url = new URL('/api/help/guides', origin)
  url.searchParams.set('context', 'wizard:' + body.session.currentStep)
  for (const locale of locales) {
    cookies.mockResolvedValue({ get: (name: string) => (name === 'locale' ? { name, value: locale } : undefined) })
    const response = await GET(new Request(url, { headers: { 'Accept-Language': locale === 'en' ? 'zh-CN' : 'en' } }))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.json()).toEqual({ locale, items: [article(progress.currentStep, locale, revised && locale === 'en')] })
  }
}

it('resumes all eleven saved steps with localized guides and changes just one English edition without changing progress', async () => {
  const db = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  const external = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No external requests in this fixture'))
  try {
    getDb.mockResolvedValue(createEntryDb(db.appDriver, 'admin'))
    await seed(db)
    const before = await snapshot(db)
    expect(before.sessions).toHaveLength(11)
    expect(before.events).toHaveLength(11)
    for (const merchant of merchants) await checkGuides(merchant)

    const target = merchants.find((m) => m.progress.currentStep === 'LAYOUT_PARSE')
    if (!target) throw new Error('Missing layout guide fixture')
    await db.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const old = await tx.query("UPDATE help_article SET status='ARCHIVED' WHERE slug='layout-parse' AND locale='en'")
      expect(old.rowCount).toBe(1)
      await publish(tx, 'LAYOUT_PARSE', 'en', true)
    })
    await checkGuides(target, true)
    expect(await snapshot(db)).toEqual(before)
    expect(external).not.toHaveBeenCalled()
  } finally {
    external.mockRestore()
    await db.close()
  }
}, 120_000)
