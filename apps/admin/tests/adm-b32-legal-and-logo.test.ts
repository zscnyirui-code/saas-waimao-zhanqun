// Batch 32: default legal pages for a name ending in a full stop, and /site/theme after its logo was refused.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SiteStyleForm } from '@/app/site/theme/site-style-form'
import { buildDefaultCompliancePage } from '@/server/merchant-site-compile'
import { loadSiteStyle } from '@/server/site-style'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

describe('default legal pages', () => {
  it.each(['PRIVACY', 'TERMS'] as const)('%s: a name ending in a full stop gets one full stop', (pageType) => {
    for (const locale of ['en', 'zh-CN', 'zh-TW'] as const) {
      const text = JSON.stringify(buildDefaultCompliancePage(pageType, locale, { name: 'Delta Lamps Co., Ltd.' }))
      expect(text).toContain('Delta Lamps Co., Ltd.')
      expect(text).not.toMatch(/Ltd\.[.。]/)
      const plain = JSON.stringify(buildDefaultCompliancePage(pageType, locale, { name: 'Delta Lamps' }))
      expect(plain).toContain(locale === 'en' ? 'operated by Delta Lamps.' : '由Delta Lamps')
    }
  })
})

describe('/site/theme with a logo the virus scan refused', () => {
  let tdb: TestDb
  const sql = <T = { id: string }>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })
  const one = async (text: string, params: unknown[] = []) => String((await sql(text, params))[0]?.id)
  let who: { tenantId: string; userId: string }
  const HASH = 'a'.repeat(64)

  beforeAll(async () => {
    tdb = await createTestDb()
    const tenantId = await one(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ('logo-co', 'Logo Co', 'Logo Co', 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
    )
    const userId = await one(`INSERT INTO user_account (email, display_name) VALUES ('o@logo.test', 'o') RETURNING id`)
    await sql(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [tenantId, userId])
    await sql(`INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en'])`, [tenantId])
    const asset = await one(
      `INSERT INTO asset (tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256, width, height)
       VALUES ($1, 'IMAGE', 'UPLOADED', 'k', 'image/png', 1, $2, 1, 1) RETURNING id`,
      [tenantId, HASH],
    )
    await sql('INSERT INTO brand (tenant_id, logo_asset_id) VALUES ($1, $2)', [tenantId, asset])
    who = { tenantId, userId }
  }, 120_000)
  afterAll(async () => tdb?.close())

  const form = async () => {
    const style = await loadSiteStyle(createEntryDb(tdb.appDriver, 'admin'), who as never)
    return renderToStaticMarkup(h(SiteStyleForm, { style, locale: 'en', saved: false, error: undefined }))
  }

  it('shows the logo before, and afterwards says it was refused without asking for it', async () => {
    expect(await form()).toContain('src="/api/brands/logo/')
    await sql(
      `INSERT INTO source_file (tenant_id, kind, file_name, mime_type, size_bytes, sha256, storage_key, scan_status, scan_reason)
       VALUES ($1, 'IMAGE', 'logo.png', 'image/png', 1, $2, 'k', 'REJECTED', 'virus found: Test')`,
      [who.tenantId, HASH],
    )
    const after = await form()
    expect(after).not.toContain('/api/brands/logo/')
    expect(after).toContain('Refused by the virus scan')
    expect(after).toContain('name="removeLogo"')
  })
})
