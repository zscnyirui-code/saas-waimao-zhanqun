// Page item #70 /onboarding/style-preview: generating stores real draft pages in the chosen style, from the company's
// name and confirmed facts only. Real handler, migrations and `admin` database entry.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session }))

import { POST } from '@/app/api/onboarding/generate/route'
import { classifyGenerateDraftResponse } from '@/app/onboarding/style-preview/style-preview-model'
import { assembleMerchantSiteSpecFromDb } from '@/server/merchant-site-compile'
import { readStylePreviewContent } from '@/server/onboarding-generate'
import { loadSiteTheme } from '@/server/site-theme'

const ORIGIN = 'https://admin.neutral-host.test'

describe('#70 onboarding draft generation', () => {
  let tdb: TestDb
  const who: Record<string, { tenantId: string; userId: string }> = {}

  const generate = (scheme: 'A' | 'B', builtinThemeId: string) =>
    POST(
      new Request(`${ORIGIN}/api/onboarding/generate`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ scheme, theme: scheme === 'A' ? 'technical' : 'architectural', builtinThemeId, locale: 'en' }),
      }),
    )
  const rows = <T>(sql: string) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T & Record<string, unknown>>(sql)).rows
    })

  beforeAll(async () => {
    tdb = await createTestDb()
    env.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const slug of ['acme', 'other']) {
        const t = await tx.query<{ id: string }>(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1 || ' Lighting Sdn Bhd', $1, 'MY', 'lighting', '1.0', 'ONBOARDING') RETURNING id`,
          [slug],
        )
        for (const role of slug === 'acme' ? ['OWNER', 'SALES'] : ['OWNER']) {
          const email = `${role.toLowerCase()}@${slug}.test`
          const u = await tx.query<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [email])
          await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [t.rows[0]?.id, u.rows[0]?.id, role])
          who[`${slug}:${role}`] = { tenantId: String(t.rows[0]?.id), userId: String(u.rows[0]?.id) }
        }
        await tx.query("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en','zh-CN'])", [t.rows[0]?.id])
      }
    })
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  it('stores drafts that open in the theme editor and compile for publishing', async () => {
    const owner = who['acme:OWNER']
    if (!owner) throw new Error('seed')
    env.session = owner
    const res = await generate('A', 'lighting-industrial')
    const receipt = classifyGenerateDraftResponse(res.status, await res.json())
    expect(receipt).toMatchObject({ outcome: 'template_fallback', pages: ['home', 'company', 'contact'] })

    const db = createEntryDb(tdb.appDriver, 'admin')
    expect(await loadSiteTheme(db, owner)).toMatchObject({ ok: true, themeId: 'lighting-industrial' })
    const [site] = await rows<{ id: string }>(`SELECT id FROM site WHERE tenant_id = '${owner.tenantId}'`)
    const built = await assembleMerchantSiteSpecFromDb({ db, session: owner, siteId: String(site?.id), activeLocale: 'en' })
    expect(built.theme.id).toBe('lighting-industrial')
    expect(built.siteSpec.pages.map((p) => p.route).sort()).toEqual(expect.arrayContaining(['/', '/company', '/contact', '/privacy', '/terms']))
    expect(JSON.stringify(built.siteSpec.pages)).toContain('acme Lighting Sdn Bhd')
  })

  it('keeps edited drafts when regenerated in another style and leaves other workspaces alone', async () => {
    env.session = who['acme:OWNER'] ?? null
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `UPDATE page SET draft_data = jsonb_set(draft_data, '{locales,en,root,props,title}', '"Edited"'), draft_version = draft_version + 1 WHERE route = '/company'`,
      )
    })
    expect((await generate('B', 'lighting-architectural')).status).toBe(201)
    expect(await rows("SELECT 1 FROM page WHERE draft_data #>> '{locales,en,root,props,title}' = 'Edited'")).toHaveLength(1)
    expect(await rows("SELECT 1 FROM site WHERE settings -> 'theme' ->> 'id' = 'lighting-architectural'")).toHaveLength(1)
    expect(await rows('SELECT 1 FROM page')).toHaveLength(5)
    expect(await rows(`SELECT 1 FROM page WHERE tenant_id = '${who['other:OWNER']?.tenantId}'`)).toHaveLength(0)

    env.session = who['acme:SALES'] ?? null
    expect((await generate('A', 'lighting-industrial')).status).toBe(403)
  })

  it("fills the preview with the workspace's own name and products only", async () => {
    const db = createEntryDb(tdb.appDriver, 'admin')
    const owner = who['acme:OWNER']
    const other = who['other:OWNER']
    if (!owner || !other) throw new Error('seed')
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("INSERT INTO product (tenant_id, name_zh, model_no, slug) VALUES ($1, 'Acme High Bay', 'HB-150', 'high-bay')", [owner.tenantId])
    })
    expect(await readStylePreviewContent(db, owner, 'en')).toEqual({
      companyName: 'acme Lighting Sdn Bhd',
      products: [{ name: 'Acme High Bay', model: 'HB-150' }],
    })
    expect(await readStylePreviewContent(db, other, 'en')).toEqual({ companyName: 'other Lighting Sdn Bhd', products: [] })
  })
})
