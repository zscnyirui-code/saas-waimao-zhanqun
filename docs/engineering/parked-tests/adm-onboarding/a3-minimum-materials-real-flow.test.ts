// @vitest-environment happy-dom
// A3-03: a site needs a company name, at least 3 products with at least 1 real photo each, and one contact. The upload
// step says exactly what is still missing. Real migrations and `admin` database entry.
import { randomUUID } from 'node:crypto'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { OnboardingWizard } from '@/app/onboarding/onboarding-wizard'
import { readWizardState } from '@/server/onboarding-wizard'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

type Member = { tenantId: string; userId: string }

describe('A3-03 minimum materials', () => {
  let tdb: TestDb
  const sql = (text: string, params: unknown[]) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(text, params)
    })

  const member = async (tenantId: string, role: string): Promise<Member> => {
    const userId = randomUUID()
    await sql("INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'm')", [userId, `${userId}@example.test`])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, userId, role])
    return { tenantId, userId }
  }
  const workspace = async (slug: string): Promise<Member> => {
    const tenantId = randomUUID()
    await sql(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ONBOARDING')`,
      [tenantId, slug],
    )
    return member(tenantId, 'OWNER')
  }
  const addProduct = async (who: Member, name: string, photo: 'UPLOADED' | 'AI_GENERATED' | null, status = 'DRAFT') => {
    const productId = randomUUID()
    await sql('INSERT INTO product (id, tenant_id, name_zh, slug, status) VALUES ($1, $2, $3, $4, $5)', [productId, who.tenantId, name, productId, status])
    if (photo) await addPhoto(who, productId, photo)
    return productId
  }
  const addPhoto = async (who: Member, productId: string, origin: 'UPLOADED' | 'AI_GENERATED') => {
    const assetId = randomUUID()
    await sql(
      `INSERT INTO asset (id, tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256, ai_model)
       VALUES ($1, $2, 'IMAGE', $3, $4, 'image/png', 512, $5, $6)`,
      [assetId, who.tenantId, origin, `fixture/${assetId}`, assetId.replaceAll('-', '').repeat(2), origin === 'UPLOADED' ? null : 'fixture-model'],
    )
    await sql(`INSERT INTO product_asset (tenant_id, product_id, asset_id, role, confirmed_by, confirmed_at) VALUES ($1, $2, $3, $5, $4, now())`, [who.tenantId, productId, assetId, who.userId, origin === 'UPLOADED' ? 'MAIN' : 'GALLERY'])
  }

  /** what the upload step lists as missing: item -> text */
  const missing = async (who: Member, locale: 'en' | 'zh-CN' = 'en'): Promise<Record<string, string>> => {
    const saved = await readWizardState(createEntryDb(tdb.appDriver, 'admin'), who)
    const host = document.createElement('div')
    host.innerHTML = renderToStaticMarkup(h(OnboardingWizard, { locale, saved, step: 'upload' }))
    expect(host.querySelector('[data-onboarding-step="upload"]')).not.toBeNull()
    return Object.fromEntries(
      [...host.querySelectorAll('[data-onboarding-missing]')].map((el) => [el.getAttribute('data-onboarding-missing'), el.textContent ?? '']),
    )
  }

  beforeAll(async () => {
    tdb = await createTestDb()
  }, 120_000)
  afterAll(async () => {
    await tdb?.close()
  })

  it('names the products, photos and contact still missing, and stops once the minimum is met', async () => {
    const owner = await workspace('acme')
    const bystander = await workspace('other')

    const empty = await missing(owner)
    expect(Object.keys(empty)).toEqual(expect.arrayContaining(['products', 'contact']))
    expect(empty.products).toContain('3')
    expect(empty).not.toHaveProperty('company_name') // stored at sign-up

    await addProduct(owner, 'High Bay 150', 'UPLOADED')
    await addProduct(owner, 'Retired Lamp', 'UPLOADED', 'DISCONTINUED')
    expect((await missing(owner)).products).toContain('2')

    await addProduct(owner, 'Flood 50', 'UPLOADED')
    const strip = await addProduct(owner, 'Strip 24V', null)
    const noPhoto = await missing(owner)
    expect(noPhoto).not.toHaveProperty('products')
    expect(noPhoto.photos).toContain('Strip 24V')
    expect(noPhoto.photos).not.toContain('Flood 50')

    // the photo must be real: a generated picture does not count
    const panel = await workspace('generated')
    for (const name of ['Panel A', 'Panel B']) await addProduct(panel, name, 'UPLOADED')
    await addProduct(panel, 'Panel C', 'AI_GENERATED')
    expect((await missing(panel)).photos).toContain('Panel C')

    await addPhoto(owner, strip, 'UPLOADED')
    expect(Object.keys(await missing(owner))).toEqual(['contact'])

    await sql(`INSERT INTO company_profile (tenant_id, contacts) VALUES ($1, '{"email":{"value":"sales@acme.example","public":true}}')`, [owner.tenantId])
    expect(await missing(owner)).toEqual({})

    // another workspace's products, photos and contact never fill the gap
    expect(Object.keys(await missing(bystander))).toEqual(expect.arrayContaining(['products', 'contact']))
  })

  it('says it in the language of the page', async () => {
    const owner = await workspace('language')
    const zh = await missing(owner, 'zh-CN')
    expect(zh.products).toMatch(/3.*产品/)
    expect(zh.contact).toContain('联系方式')
    const en = await missing(owner)
    expect(Object.values(en).join(' ')).not.toMatch(/[\u4e00-\u9fff]/)
    expect(en.contact).toMatch(/contact/i)
  })

  it('refuses a member without access to materials', async () => {
    const owner = await workspace('roles')
    const sales = await member(owner.tenantId, 'SALES')
    await expect(readWizardState(createEntryDb(tdb.appDriver, 'admin'), sales)).rejects.toMatchObject({ code: 'forbidden' })
  })
})
