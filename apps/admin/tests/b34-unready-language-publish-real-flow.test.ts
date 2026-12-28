// A site with languages that cannot be finished still publishes, and says which languages were left out and why.
// Real migrations, `admin` entry, the real editor actions; only the storage target is captured.

import { randomUUID } from 'node:crypto'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { GET } from '@/app/api/releases/route'
import { toPuckData } from '@/editor/puck-data'
import { listSitePages } from '@/server/editor-lifecycle'
import { configureStorefrontPublishTarget, runPublishRelease } from '@/server/editor-publish'
import type { StorefrontPublishTarget } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { triggerExplicitSitePublish } from '@/server/site-releases'
import { loadTemplateSnapshot, saveSiteTemplate } from '@/server/site-template-switch'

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

beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  env.getDb.mockResolvedValue(db)
}, 120_000)
afterAll(async () => {
  await tdb?.close()
})

describe('b34 publishing with a language that is not ready', () => {
  it.each([
    ['with a template', true],
    ['without a template', false],
  ])(
    '%s: German and Spanish are named as left out, every time',
    async (_name, template) => {
      const shop = await openShop(template ? 'de-template' : 'de-plain')
      env.session = shop
      await generate(shop)
      await asPlatform(
        `UPDATE site SET locales = ARRAY['en', 'de', 'es'], settings = jsonb_set(settings, '{locales}', '["en", "de", "es"]') WHERE tenant_id = $1`,
        [shop.tenantId],
      )
      if (template) {
        const current = await loadTemplateSnapshot(db, shop)
        await saveSiteTemplate(db, shop, current.siteId, {
          themeId: 'lighting-architectural',
          mode: 'switch_template',
          inquiryAccentPreset: 'indigo',
          applyScope: 'draft_only',
          rearrangeBlocks: false,
          publish: false,
          baseUpdatedAt: current.updatedAt,
        })
      }
      const { files, target } = captured()
      configureStorefrontPublishTarget(target)
      const checklist = await GET(new Request('http://admin.test/api/releases?draftChecks=en'))
      const told = ((await checklist.json()) as { draftLeftOut?: { text: string }[] }).draftLeftOut?.map((n) => n.text).join('\n') ?? ''
      expect(told).toContain('German')
      expect(told).toContain('Spanish')
      for (const round of [1, 2]) {
        const result = await triggerExplicitSitePublish(db, shop, 'en')
        expect(result, `publish ${round}`).toMatchObject({ ok: true })
        const said = result.ok ? (result.notices ?? []).map((n) => n.text).join('\n') : ''
        expect(said).toContain('German')
        expect(said).toContain('Spanish')
      }
      expect(files.has('index.html')).toBe(true)
      expect([...files.keys()].some((path) => path.startsWith('de/') || path.startsWith('es/'))).toBe(false)
    },
    120_000,
  )

  it('the publish in the editor names them too', async () => {
    const shop = await openShop('de-editor')
    env.session = shop
    await generate(shop)
    await asPlatform(`UPDATE site SET locales = ARRAY['en', 'de'], settings = jsonb_set(settings, '{locales}', '["en", "de"]') WHERE tenant_id = $1`, [
      shop.tenantId,
    ])
    const home = (await listSitePages(db, shop)).find((p) => p.pageType === 'HOME')
    const [row] = await asPlatform<{ site_id: string; en: PageData }>("SELECT site_id, draft_data -> 'locales' -> 'en' AS en FROM page WHERE id = $1", [
      home?.pageId,
    ])
    const result = await runPublishRelease(toPuckData(row?.en as PageData), 'en', {
      target: { siteId: String(row?.site_id), pageId: String(home?.pageId), expectedDraftVersion: Number(home?.draftVersion) },
      storefrontTarget: captured().target,
    })
    expect(result).toMatchObject({ ok: true })
    expect(result.ok ? (result.notices ?? []).map((n) => n.text).join('\n') : '').toContain('German')
  }, 120_000)
})
