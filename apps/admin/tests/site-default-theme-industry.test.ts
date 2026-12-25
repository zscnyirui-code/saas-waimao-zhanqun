// C1-04: each industry has its own three themes, so a small-appliance site that has not saved a style shows, and is built
// with, a small-appliance theme. Real handler, compile step, migrations and `admin` database entry.
import { getBuiltinThemeById } from '@platform/renderer/builtin-themes'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ getDb: vi.fn(), session: { tenantId: '', userId: '' } }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))

import { GET as currentTheme } from '@/app/api/merchant/site/theme/route'
import { assembleMerchantSiteSpecFromDb } from '@/server/merchant-site-compile'

let tdb: TestDb
const who: Record<string, { tenantId: string; userId: string; siteId: string }> = {}

beforeAll(async () => {
  tdb = await createTestDb()
  env.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const id = async (text: string, params: unknown[]) => String((await tx.query<{ id: string }>(`${text} RETURNING id`, params)).rows[0]?.id)
    for (const pack of ['small_appliance', 'lighting']) {
      const slug = pack.replace('_', '-')
      const tenantId = await id(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'CN', $2, '1.0', 'ACTIVE')`,
        [`acme-${slug}`, pack],
      )
      const userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`owner@${slug}.test`])
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
      const siteId = await id("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en'])", [tenantId])
      who[pack] = { tenantId, userId, siteId }
    }
  })
}, 120_000)
afterAll(async () => {
  await tdb?.close()
})

const as = (pack: string) => {
  const w = who[pack]
  if (!w) throw new Error('seed')
  env.session = { tenantId: w.tenantId, userId: w.userId }
  return w
}

it.each(['small_appliance', 'lighting'])('/site/templates shows a %s theme as current before anything is saved', async (pack) => {
  const { siteId } = as(pack)
  const body = (await (await currentTheme()).json()) as { siteId: string; themeId: string }
  expect(body.siteId).toBe(siteId)
  expect(getBuiltinThemeById(body.themeId)?.industry).toBe(pack)
})

it.each(['small_appliance', 'lighting'])('a %s site is built with its own industry theme before anything is saved', async (pack) => {
  const { siteId } = as(pack)
  const built = await assembleMerchantSiteSpecFromDb({ db: await env.getDb(), session: env.session, siteId, activeLocale: 'en' })
  expect(getBuiltinThemeById(built.theme.id)?.industry).toBe(pack)
})
