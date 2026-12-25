// A3-09: the style picked in the onboarding wizard is the one selected when the merchant opens /onboarding/style-preview.
// Real wizard and generate handlers, page component, migrations and `admin` database entry.
import { createElement as h, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ getDb: vi.fn(), session: { tenantId: '', userId: '' } }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: async () => false }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { POST as generate } from '@/app/api/onboarding/generate/route'
import { POST as saveWizard } from '@/app/api/onboarding/wizard/route'
import StylePreviewPage from '@/app/onboarding/style-preview/page'

const ORIGIN = 'https://admin.neutral-host.test'
const post = (path: string, body: unknown) =>
  new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })

let tdb: TestDb
const who: Record<string, { tenantId: string; userId: string }> = {}
const as = (slug: string) => {
  env.session = who[slug] ?? env.session
}
const shownScheme = async (search: Record<string, string> = {}) => {
  const page = (await StylePreviewPage({ searchParams: Promise.resolve(search) })) as ReactElement
  return /data-active-scheme="([ABC])"/.exec(renderToStaticMarkup(h('div', null, page)))?.[1]
}

beforeAll(async () => {
  tdb = await createTestDb()
  env.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const id = async (text: string, params: unknown[]) => String((await tx.query<{ id: string }>(`${text} RETURNING id`, params)).rows[0]?.id)
    for (const slug of ['acme', 'globex']) {
      const tenantId = await id(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'CN', 'lighting', '1.0', 'ACTIVE')`,
        [slug],
      )
      const userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`owner@${slug}.test`])
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
      await tx.query("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en'])", [tenantId])
      who[slug] = { tenantId, userId }
    }
  })
}, 120_000)
afterAll(async () => {
  await tdb?.close()
})

it('opens on the style saved in the wizard, for that workspace only; a style in the address still wins', async () => {
  as('acme')
  const saved = await saveWizard(post('/api/onboarding/wizard', { theme: 'catalog' }))
  expect(saved.ok, await saved.clone().text()).toBe(true)
  expect(await shownScheme()).toBe('C')
  expect(await shownScheme({ scheme: 'B' })).toBe('B')
  as('globex')
  expect(await shownScheme()).toBe('A')
})

it('once drafts were generated in a style, that style is shown', async () => {
  as('acme')
  const res = await generate(post('/api/onboarding/generate', { scheme: 'B', theme: 'architectural', builtinThemeId: 'lighting-architectural', locale: 'en' }))
  expect(res.status, await res.clone().text()).toBe(201)
  expect(await shownScheme()).toBe('B')
})
