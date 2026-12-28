// Batch 33, lane K: a new merchant's walk through facts and products.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, describe, expect, it } from 'vitest'
import { attributeKeyFor, CERTIFICATE_ATTRIBUTES } from '@/lib/fact-attributes'
import { classifyHighRiskCategory } from '@/lib/fact-evidence-rule'
import { readPhoto } from '@/server/photo-publication'
import { knownSpecName, specNames } from '@/server/spec-names'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const kind = (key: string) => classifyHighRiskCategory({ attributeKey: key, riskLevel: 'LOW' })

describe('fact attributes by name', () => {
  it('names certificates properly on the public page, also under hand-typed keys', () => {
    for (const [key, name] of CERTIFICATE_ATTRIBUTES) {
      expect(knownSpecName(key, 'en')).toBe(name)
      expect(kind(key)).toBe('certification')
    }
    expect(knownSpecName('ce_certificate', 'en')).toBe('CE')
    expect(knownSpecName('x_rohs', 'zh-CN')).toBe('RoHS')
    expect(knownSpecName('cert_iso9001', 'ar')).toBe('ISO 9001')
  })

  it('turns a typed name into the key the evidence rule knows', () => {
    const known = specNames('en')
    expect(attributeKeyFor('CE', known)).toEqual({ key: 'cert_ce' })
    expect(attributeKeyFor('CE 认证', known)).toEqual({ key: 'cert_ce' })
    expect(attributeKeyFor('iso 9001', known)).toEqual({ key: 'cert_iso_9001' })
    expect(attributeKeyFor('Country of origin', known)).toEqual({ key: 'country_of_origin' })
    expect(attributeKeyFor('原产国', specNames('zh-CN'))).toEqual({ key: 'country_of_origin' })
    expect(attributeKeyFor('workshop_summary', known)).toEqual({ key: 'workshop_summary' })
    const own = attributeKeyFor('Salt spray certificate', known)
    expect(own).toEqual({ key: 'x_salt_spray_certificate', ownName: 'Salt spray certificate' })
    expect(kind(own.key)).toBe('certification')
    expect(kind(attributeKeyFor('耐盐雾认证', known).key)).toBe('certification')
    expect(kind(attributeKeyFor('产地证明', known).key)).toBe('origin')
    expect(attributeKeyFor('外壳工艺', known).key).toMatch(/^x_[a-z0-9]+$/)
    expect(attributeKeyFor('外壳工艺', known).key).not.toBe(attributeKeyFor('外壳颜色', known).key)
  })
})

describe('theme choice during setup', () => {
  it('has the theme name /site/theme shows and the colours the site will have', async () => {
    const { themeChoiceName, ThemeLook } = await import('@/app/onboarding/theme-look')
    expect(themeChoiceName('A', 'lighting-industrial', 'en')).toBe('Theme A: Industrial High-Bay')
    expect(themeChoiceName('C', 'lighting-studio', 'zh-CN')).toBe('主题 C：照明工作室')
    const look = (ownColors: Record<string, string> | null) => renderToStaticMarkup(h(ThemeLook, { themeId: 'lighting-industrial', ownColors, locale: 'en' }))
    expect(look(null)).toContain('data-theme-color="#f59e0b"')
    expect(look(null)).toContain('Dark background')
    expect(look(null)).not.toContain('own saved colours')
    expect(look({ primary: '#0b4f8a' })).toContain('data-theme-color="#0b4f8a"')
    expect(look({ primary: '#0b4f8a' })).toContain('Your own saved colours stay')
  })
})

describe('the approval page of a photo', () => {
  let tdb: TestDb
  afterAll(async () => tdb?.close())

  it('knows that the photo is already a main photo', async () => {
    tdb = await createTestDb()
    const sql = (text: string, params: unknown[] = []) =>
      tdb.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        return (await tx.query<{ id: string }>(text, params)).rows
      })
    const one = async (text: string, params: unknown[] = []) => String((await sql(text, params))[0]?.id)
    const tenantId = await one(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ('photo-co', 'Photo Co', 'Photo Co', 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
    )
    const userId = await one(`INSERT INTO user_account (email, display_name) VALUES ('o@photo.test', 'o') RETURNING id`)
    await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [tenantId, userId])
    const asset = await one(
      `INSERT INTO asset (tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256, width, height)
       VALUES ($1, 'IMAGE', 'UPLOADED', 'k', 'image/png', 1, $2, 1, 1) RETURNING id`,
      [tenantId, 'b'.repeat(64)],
    )
    const db = createEntryDb(tdb.appDriver, 'admin')
    const read = () => readPhoto(db, { tenantId, userId } as never, asset)
    expect((await read()).isMainPhoto).toBe(false)
    const product = await one(`INSERT INTO product (tenant_id, sku, slug, name_zh) VALUES ($1, 'L-1', 'l-1', 'L') RETURNING id`, [tenantId])
    // confirmed by the member, as the product form stores it
    await sql(
      `INSERT INTO product_asset (tenant_id, product_id, asset_id, role, sort_order, confirmed_by, confirmed_at) VALUES ($1, $2, $3, 'MAIN', 0, $4, now())`,
      [tenantId, product, asset, userId],
    )
    expect((await read()).isMainPhoto).toBe(true)
  }, 120_000)
})
