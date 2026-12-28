// B2-09: nothing the platform writes itself may read as a certification claim: every industry pack's generated site in
// each open language with its legal pages and styles, and the starter texts of every block, give no finding.

import { ALL_BUILTIN_THEMES } from '@platform/renderer/builtin-themes'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { DEFAULT_INDUSTRY_PACKS } from '../../../packages/industry-packs/src'
import type { AttributeDef } from '../../../packages/industry-packs/src/types'

const ctx = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { demoHomePage } from '@/app/editor/demo-page'
import { certificationFindings, releaseCertificationFindings } from '@/server/certification-claims'
import { assembleMerchantSiteSpecFromDb } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { openFactEvidenceDb } from './fact-evidence-fixture'

const LOCALES = ['en', 'zh-CN', 'zh-TW'] as const
// an option whose label the buyer reads as a claim: choosing it needs the certificate (tested below)
const MERCHANT_CHOICES_THAT_CLAIM: ReadonlySet<string> = new Set(['fsc_paper'])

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
      const pack = DEFAULT_INDUSTRY_PACKS.find((p) => p.code === code)
      if (!pack) throw new Error(code)
      // the test database publishes only some packs; publish the others so every one is swept
      const published = await env.sql(`SELECT 1 FROM industry_pack p JOIN pack_version v ON v.pack_id = p.id WHERE p.code = $1 AND v.status = 'PUBLISHED'`, [
        code,
      ])
      if (published.length === 0) {
        await env.sql('INSERT INTO industry_pack (code, names) VALUES ($1, $2::jsonb) ON CONFLICT (code) DO NOTHING', [code, JSON.stringify(pack.labels)])
        await env.sql(
          `INSERT INTO pack_version (pack_id, version, status, changelog, published_at)
           SELECT id, '1.0', 'PUBLISHED', '{"zh-CN":"初始版本","en":"Initial release"}', now() FROM industry_pack WHERE code = $1`,
          [code],
        )
      }
      const ws = await env.workspace(`sweep-${code.replaceAll('_', '-')}`)
      const { tenantId } = ws.OWNER
      await env.sql(`UPDATE tenant SET industry_pack = $2, industry_pack_version = '1.0' WHERE id = $1`, [tenantId, code])
      await env.sql('INSERT INTO company_profile (tenant_id) VALUES ($1)', [tenantId])
      const siteId = (
        await env.sql<{ id: string }>(`INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', $2) RETURNING id`, [tenantId, [...LOCALES]])
      )[0]?.id as string
      // every spec of the pack filled in, one product for each choice of an option list
      const choices = (a: AttributeDef) => (a.enumOptions ?? []).map((o) => o.code).filter((c) => !MERCHANT_CHOICES_THAT_CLAIM.has(c))
      const products = Math.max(1, ...pack.attributes.map((a) => choices(a).length))
      const specValue = (a: AttributeDef, n: number) => {
        if (a.valueType === 'enum') return { t: 'enum', code: choices(a)[n % choices(a).length] }
        if (a.valueType === 'boolean') return { t: 'boolean', b: true }
        if (a.valueType === 'number') return { t: 'number', n: 12 }
        if (a.valueType === 'range') return { t: 'range', min: 1, max: 9 }
        return { t: 'text', text: 'Standard' }
      }
      for (let n = 0; n < products; n++) {
        const productId = (
          await env.sql<{ id: string }>(`INSERT INTO product (tenant_id, slug, name_zh, status) VALUES ($1, $2, $2, 'ACTIVE') RETURNING id`, [
            tenantId,
            `sample-${n}`,
          ])
        )[0]?.id
        await env.db.asTenant({ ...ws.OWNER, actor: 'MEMBER' }, async (tx) => {
          for (const attribute of pack.attributes) {
            await tx.query(
              `INSERT INTO fact (tenant_id, subject_type, subject_id, attribute_key, value, origin, status, confirmed_by, confirmed_at)
               VALUES ($1, 'PRODUCT', $2, $3, $4::jsonb, 'OWNER_INPUT', 'CONFIRMED', $5, now())`,
              [tenantId, productId, attribute.key, JSON.stringify(specValue(attribute, n)), ws.OWNER.userId],
            )
          }
        })
      }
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
        // the spec tables are really there
        expect(JSON.stringify(assembled.generatedCatalogPages)).toContain(pack.attributes[0]?.labels.en)
        for (const ui of ['en', 'zh-CN'] as const) {
          expect((await releaseCertificationFindings(env.db, ws.OWNER, assembled, ui)).map((f) => f.message)).toEqual([])
        }
      }
    },
    120_000,
  )

  it('an option label the buyer reads as a claim is one: FSC certified paperboard', async () => {
    const [ws] = [await env.workspace('sweep-fsc')]
    await env.sql('INSERT INTO company_profile (tenant_id) VALUES ($1)', [ws.OWNER.tenantId])
    await env.db.asTenant({ ...ws.OWNER, actor: 'MEMBER' }, (tx) =>
      tx.query(
        `INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin, status, confirmed_by, confirmed_at)
         VALUES ($1, 'COMPANY', 'sustainability_attribute', '{"t":"enum","code":"fsc_paper"}', 'OWNER_INPUT', 'CONFIRMED', $2, now())`,
        [ws.OWNER.tenantId, ws.OWNER.userId],
      ),
    )
    const shown = { siteSpec: { settings: {} }, authoredSpecPages: [], generatedCatalogPages: [], buyerPages: { factory: ['FSC Certified Paperboard'] } }
    const findings = await releaseCertificationFindings(env.db, ws.OWNER, shown as never, 'en')
    expect(findings.map((f) => f.severity)).toEqual(['BLOCKER', 'BLOCKER']) // the English and the Chinese label
    expect(findings[0]?.message).toContain('FSC Certified Paperboard')
  })

  it('starter texts of every block and the sample home page', () => {
    const texts = [
      ...FULL_BLOCK_REGISTRY.list().map((def) => ({ name: def.type, content: def.defaults })),
      ...LOCALES.map((locale) => ({ name: `sample ${locale}`, content: demoHomePage(locale === 'en' ? 'en' : 'zh-CN') })),
    ].map(({ name, content }) => ({ where: { kind: 'page' as const, name }, locale: null, content }))
    expect(certificationFindings(texts, { own: [], partner: [] }, 'en').map((f) => f.message)).toEqual([])
  })
})
