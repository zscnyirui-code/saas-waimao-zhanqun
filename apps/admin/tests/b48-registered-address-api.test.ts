// Batch 48: reading the company profile offers the factory and office address apart from the registered one,
// writes nothing, and neither another workspace nor the published site gets the registered address.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({
  currentSession: async () => env.session,
  requireSession: async () => env.session,
}))

import { GET } from '@/app/api/company/profile/route'
import { assembleMerchantSiteSpecFromDb } from '@/server/merchant-site-compile'

describe('batch 48: company profile addresses', () => {
  let tdb: TestDb
  const who: Record<string, { tenantId: string; userId: string }> = {}
  const asPlatform = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T & Record<string, unknown>>(sql, params)).rows
    })
  const read = async (tenant: string) => {
    env.session = who[tenant] ?? null
    return ((await (await GET()).json()) as { profile: { registeredAddress: string; factoryAddress: string } }).profile
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    env.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    for (const slug of ['acme', 'other']) {
      const [t] = await asPlatform<{ id: string }>(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
        [slug],
      )
      const [u] = await asPlatform<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`owner@${slug}.test`])
      await asPlatform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [t?.id, u?.id])
      who[slug] = { tenantId: String(t?.id), userId: String(u?.id) }
    }
    await asPlatform(
      `INSERT INTO company_profile (tenant_id, factory_address, contacts)
       VALUES ($1, '1 Mill Road, Ipoh', '{"address":{"value":"1 Mill Road, Ipoh","public":true}}')`,
      [who.acme?.tenantId],
    )
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('returns the factory address beside an empty registered one and stores nothing', async () => {
    expect(await read('acme')).toMatchObject({ registeredAddress: '', factoryAddress: '1 Mill Road, Ipoh' })
    expect(await read('other')).toMatchObject({ registeredAddress: '', factoryAddress: '' })
    expect(await asPlatform('SELECT registered_address FROM company_profile')).toEqual([{ registered_address: null }])
  })

  it('keeps a saved registered address off the website', async () => {
    await asPlatform("UPDATE company_profile SET registered_address = '8 Court Street Registry' WHERE tenant_id = $1", [who.acme?.tenantId])
    const [site] = await asPlatform<{ id: string }>('INSERT INTO site (tenant_id) VALUES ($1) RETURNING id', [who.acme?.tenantId])
    const spec = await assembleMerchantSiteSpecFromDb({
      db: createEntryDb(tdb.appDriver, 'admin'),
      session: who.acme as never,
      siteId: String(site?.id),
      activeLocale: 'en',
    })
    const all = JSON.stringify(spec)
    expect(all).toContain('1 Mill Road')
    expect(all).not.toContain('Court Street')
  })
})
