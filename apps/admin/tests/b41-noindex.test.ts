// Batch 41: after verification the live version stays noindex until it is published again, and the merchant is told.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { listSeoPagesMeta } from '@/app/api/seo/_lib/service'
import { SeoOverview } from '@/app/seo/seo-overview'
import { loadSiteOverview } from '@/server/site-overview'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

let tdb: TestDb
const sql = (text: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<Record<string, string>>(text, params)).rows
  })

beforeAll(async () => {
  tdb = await createTestDb()
  // rows are written straight as live releases: the release flow itself is not what is under test
  await tdb.admin.transaction(async (tx) => {
    await tx.query('ALTER TABLE site_release DISABLE TRIGGER USER')
    await tx.query('ALTER TABLE tenant DISABLE TRIGGER USER')
    await tx.query('ALTER TABLE page DROP CONSTRAINT page_draft_document_check')
    await tx.query('ALTER TABLE site_release DROP CONSTRAINT site_release_qa_required')
  })
}, 120_000)
afterAll(async () => {
  await tdb?.close()
})

describe('b41: indexing state of the live version', () => {
  it('says to publish again while the live version predates the verification, and nothing after publishing', async () => {
    const [t] = await sql(
      "INSERT INTO tenant (slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ('b41-s','Co','Co','SG','lighting','1.0','ACTIVE') RETURNING id::text AS id",
    )
    const [u] = await sql("INSERT INTO user_account (email,display_name) VALUES ('b41@example.test','o') RETURNING id::text AS id")
    await sql("INSERT INTO membership (tenant_id,user_id,role,status) VALUES ($1::uuid,$2::uuid,'OWNER','ACTIVE')", [t?.id, u?.id])
    const who = { tenantId: String(t?.id), userId: String(u?.id) }
    const [site] = await sql("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1::uuid, 'en', ARRAY['en']) RETURNING id::text AS id", [
      who.tenantId,
    ])
    await sql("INSERT INTO page (tenant_id, site_id, route, page_type, status, draft_data) VALUES ($1::uuid, $2::uuid, '/', 'HOME', 'DRAFT', '{}')", [
      who.tenantId,
      site?.id,
    ])
    let version = 0
    const publish = async () => {
      const [spec] = await sql(
        "INSERT INTO site_spec_version (tenant_id, site_id, version, schema_version, spec, author_type, author_id, status) VALUES ($1::uuid,$2::uuid,$3,'1','{}','OWNER',$4::uuid,'APPROVED') RETURNING id::text AS id",
        [who.tenantId, site?.id, ++version, who.userId],
      )
      await sql("UPDATE site_release SET status = 'SUPERSEDED' WHERE site_id = $1::uuid AND status = 'LIVE'", [site?.id])
      const [release] = await sql(
        "INSERT INTO site_release (tenant_id, site_id, spec_version_id, status, fact_check, published_at) VALUES ($1::uuid,$2::uuid,$3::uuid,'LIVE','{}', now()) RETURNING id::text AS id",
        [who.tenantId, site?.id, spec?.id],
      )
      await sql('UPDATE site SET current_release_id = $2::uuid WHERE id = $1::uuid', [site?.id, release?.id])
    }
    const db = createEntryDb(tdb.appDriver, 'admin')
    const state = async () => [(await listSeoPagesMeta(db, who)).site.indexingStatus, (await loadSiteOverview(db, who))?.noindexSinceVerification]

    await publish()
    expect(await state()).toEqual(['subdomain_noindex', false])

    // verification raises the level and leaves the stored site status as it was
    await sql("UPDATE tenant SET trust_level = 'T1', kyc_verified_at = now() WHERE id = $1::uuid", [who.tenantId])
    expect((await sql('SELECT site_status FROM tenant WHERE id = $1::uuid', [who.tenantId]))[0]?.site_status).toBe('SUBDOMAIN_ONLY')
    expect(await state()).toEqual(['republish_needed', true])
    const html = renderToStaticMarkup(h(SeoOverview, { locale: 'zh-CN', inventory: await listSeoPagesMeta(db, who), redirectCount: 0, denied: false }))
    expect(html).toContain('href="/site/releases"')
    expect(html).toContain('重新发布')

    await publish()
    expect(await state()).toEqual(['open', false])
  }, 60_000)
})
