// B2-09: nothing the platform writes itself may read as a certification claim: every industry pack's generated site in
// each open language with its legal pages and styles, and the starter texts of every block, give no finding.

import { ALL_BUILTIN_THEMES } from '@platform/renderer/builtin-themes'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { DEFAULT_INDUSTRY_PACKS } from '../../../packages/industry-packs/src'

const ctx = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { demoHomePage } from '@/app/editor/demo-page'
import { certificationFindings, releaseCertificationFindings } from '@/server/certification-claims'
import { assembleMerchantSiteSpecFromDb } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { openFactEvidenceDb } from './fact-evidence-fixture'

const LOCALES = ['en', 'zh-CN', 'zh-TW'] as const

describe('the platform’s own texts pass the certification check', () => {
  let env: Awaited<ReturnType<typeof openFactEvidenceDb>>
  beforeAll(async () => {
    env = await openFactEvidenceDb()
    ctx.getDb.mockResolvedValue(env.db)
  }, 120_000)
  afterAll(async () => {
    await env?.tdb.close()
  })

  it.each(DEFAULT_INDUSTRY_PACKS.map((pack) => pack.code))(
    'generated site of the %s pack',
    async (code) => {
      // only a published pack can be chosen
      const published = await env.sql(
        `SELECT 1 FROM industry_pack p JOIN pack_version v ON v.pack_id = p.id WHERE p.code = $1 AND v.status = 'PUBLISHED'`,
        [code],
      )
      if (published.length === 0) return
      const ws = await env.workspace(`sweep-${code.replaceAll('_', '-')}`)
      const { tenantId } = ws.OWNER
      await env.sql('UPDATE tenant SET industry_pack = $2 WHERE id = $1', [tenantId, code])
      await env.sql('INSERT INTO company_profile (tenant_id) VALUES ($1)', [tenantId])
      const siteId = (
        await env.sql<{ id: string }>(`INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', $2) RETURNING id`, [tenantId, [...LOCALES]])
      )[0]?.id as string
      await env.sql(`INSERT INTO product (tenant_id, slug, name_zh, status) VALUES ($1, 'sample', 'Sample', 'ACTIVE')`, [tenantId])
      const own = ALL_BUILTIN_THEMES.filter((theme) => theme.industry === code)
      const themes = own.length ? own : ALL_BUILTIN_THEMES.slice(0, 1)
      await generateOnboardingDraft(env.db, ws.OWNER, { scheme: 'A', theme: 'technical', builtinThemeId: String(themes[0]?.id), locale: 'en' })
      for (const theme of themes) {
        const assembled = await assembleMerchantSiteSpecFromDb({
          db: env.db,
          session: ws.OWNER,
          siteId,
          activeLocale: 'en',
          storefrontTarget: null,
          visualSnapshot: { theme: { id: theme.id } },
        })
        expect(new Set(assembled.authoredSpecPages.map((page) => page.locale))).toEqual(new Set(LOCALES))
        for (const ui of ['en', 'zh-CN'] as const) {
          expect((await releaseCertificationFindings(env.db, ws.OWNER, assembled, ui)).map((f) => f.message)).toEqual([])
        }
      }
    },
    120_000,
  )

  it('starter texts of every block and the sample home page', () => {
    const texts = [
      ...FULL_BLOCK_REGISTRY.list().map((def) => ({ name: def.type, content: def.defaults })),
      ...LOCALES.map((locale) => ({ name: `sample ${locale}`, content: demoHomePage(locale === 'en' ? 'en' : 'zh-CN') })),
    ].map(({ name, content }) => ({ where: { kind: 'page' as const, name }, locale: null, content }))
    expect(certificationFindings(texts, { own: [], partner: [] }, 'en').map((f) => f.message)).toEqual([])
  })
})
