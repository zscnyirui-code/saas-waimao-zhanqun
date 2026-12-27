// The buyer's inquiry confirmation names the merchant by its brand name in the mail's language (migration 1421).
// Real migrations (PGlite), the storefront's database entry; without a mail key the row stays queued and is read back.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { sendInquiryReceipt } from '../src/inquiry-receipt.ts'

const CHINESE = '宁波钴光照明有限公司'
let fx: TestDb
let edge: Db

const sql = <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
  fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(text, params)).rows
  })

async function tenant(slug: string, profile?: { shortNames?: object; legalNames?: object; visibility?: object }) {
  const id = randomUUID()
  await sql(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $2, $3, $3, 'CN', 'lighting', '1.0', 'ACTIVE')`,
    [id, slug, CHINESE],
  )
  if (profile) {
    await sql('INSERT INTO company_profile (tenant_id, short_names, legal_names, field_visibility) VALUES ($1, $2::jsonb, $3::jsonb, $4::jsonb)', [
      id,
      JSON.stringify(profile.shortNames ?? {}),
      JSON.stringify(profile.legalNames ?? {}),
      JSON.stringify(profile.visibility ?? {}),
    ])
  }
  return id
}

async function confirmation(tenantId: string, landingPath: string) {
  const id = randomUUID()
  const key = `rcpt-${id}`
  await sql(
    `INSERT INTO inquiry (id, tenant_id, channel, buyer_name, buyer_email, message, idempotency_key, buyer_country)
     VALUES ($1, $2, 'WEB_FORM', 'Lars', 'lars@buyer.example.invalid', 'Hello', $3, 'NO')`,
    [id, tenantId, key],
  )
  await sendInquiryReceipt(edge, tenantId, key, landingPath, null)
  const [row] = await sql<{ from_name: string; subject: string; body_text: string }>(
    'SELECT from_name, subject, body_text FROM outbound_message WHERE tenant_id = $1 AND inquiry_id = $2',
    [tenantId, id],
  )
  return row
}

beforeAll(async () => {
  vi.stubEnv('RESEND_API_KEY', '')
  fx = await createTestDb({ files: loadMigrations(), cache: false })
  edge = createEntryDb(fx.appDriver, 'edge')
}, 180_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  await fx?.close()
})

describe('inquiry confirmation names the brand', () => {
  it('uses the brand name of each language, and never another tenant’s', async () => {
    const own = await tenant('brand-own', { shortNames: { en: 'Cobalt Lighting', 'zh-CN': '钴光' } })
    await tenant('brand-other', { shortNames: { en: 'Other Brand', 'zh-CN': '别家' } })
    const en = await confirmation(own, '/en/contact')
    expect(en).toMatchObject({ from_name: 'Cobalt Lighting', subject: 'We received your inquiry - Cobalt Lighting' })
    expect(en?.body_text).toContain('Thank you for contacting Cobalt Lighting.')
    expect(await confirmation(own, '/zh-CN/contact')).toMatchObject({ from_name: '钴光', subject: '我们已收到您的询盘 - 钴光' })
  })

  it('reads an English legal name when there is no display name, and keeps the registered name otherwise', async () => {
    const legalOnly = await tenant('brand-legal', { legalNames: { 'zh-CN': 'Ningbo Cobalt Lighting Co., Ltd.' } })
    expect((await confirmation(legalOnly, '/en/contact'))?.from_name).toBe('Ningbo Cobalt Lighting Co., Ltd.')
    const none = await tenant('brand-none')
    expect((await confirmation(none, '/en/contact'))?.from_name).toBe(CHINESE)
    expect((await confirmation(none, '/zh-CN/contact'))?.from_name).toBe(CHINESE)
    const hidden = await tenant('brand-hidden', { shortNames: { en: 'Cobalt Lighting' }, visibility: { companyName: 'private' } })
    expect((await confirmation(hidden, '/en/contact'))?.from_name).toBe(CHINESE)
  })

  it('gives the storefront role no access to the company profile', async () => {
    const id = await tenant('brand-closed', { shortNames: { en: 'Cobalt Lighting' } })
    await expect(edge.asPublic({ tenantId: id }, (tx) => tx.query('SELECT short_names FROM company_profile'))).rejects.toThrow()
  })
})
