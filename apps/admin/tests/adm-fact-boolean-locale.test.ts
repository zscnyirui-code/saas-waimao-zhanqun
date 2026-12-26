// B2-01: a yes/no fact value follows the reader's language (merchant ledger and published buyer pages); the stored value stays a boolean.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session }))

import { PATCH as edit } from '@/app/api/merchant/facts/[factId]/route'
import { GET as list } from '@/app/api/merchant/facts/route'
import { buildMerchantBuyerPagesInput } from '@/server/merchant-site-compile'

const ORIGIN = 'https://admin.neutral-host.test'
type Row = { id: string; valueDisplay: string; editableText?: string | null; status: string }

describe('yes/no fact values in the reader language', () => {
  let tdb: TestDb
  const users: Record<string, { tenantId: string; userId: string }> = {}
  const as = (name: string) => {
    who.session = users[name] ?? null
  }
  const sql = <R = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<R>(text, values)).rows
    })
  const draft = async (key: string, value: unknown) =>
    (
      await sql<{ id: string }>(
        `INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin, risk_level, status)
         VALUES ($1, 'COMPANY', $2, $3::jsonb, 'OWNER_INPUT', 'LOW', 'DRAFT') RETURNING id::text AS id`,
        [users.boss?.tenantId, key, JSON.stringify(value)],
      )
    )[0]?.id ?? ''
  const stored = async (id: string) => (await sql('SELECT value, status FROM fact WHERE id = $1', [id]))[0]
  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    who.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    for (const [name, tenant, role] of [
      ['boss', 'acme', 'OWNER'],
      ['sales', 'acme', 'SALES'],
      ['other', 'other', 'OWNER'],
    ] as const) {
      await sql(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') ON CONFLICT (slug) DO NOTHING`,
        [tenant],
      )
      await sql('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${name}@x.test`])
      const rows = await sql<{ tenant_id: string; user_id: string }>(
        `INSERT INTO membership (tenant_id, user_id, role, status)
         SELECT t.id, u.id, $3, 'ACTIVE' FROM tenant t, user_account u WHERE t.slug = $1 AND u.email = $2
         RETURNING tenant_id::text, user_id::text`,
        [tenant, `${name}@x.test`, role],
      )
      users[name] = { tenantId: rows[0]?.tenant_id ?? '', userId: rows[0]?.user_id ?? '' }
    }
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  const headers = (locale: string) => ({ origin: ORIGIN, 'content-type': 'application/json', cookie: `locale=${locale}` })

  it.each([
    ['zh-CN', '是', '否'],
    ['en', 'Yes', 'No'],
  ])('the %s ledger reads and edits a yes/no value in that language', async (locale, yes, no) => {
    as('boss')
    const id = await draft(`sample_available_${locale.slice(0, 2)}`, { t: 'boolean', b: true })
    const read = async () => {
      const res = await list(new Request(`${ORIGIN}/api/merchant/facts`, { headers: headers(locale) }))
      return ((await res.json()) as { items: Row[] }).items.find((item) => item.id === id)
    }
    expect(await read()).toMatchObject({ valueDisplay: yes, editableText: yes })
    const res = await edit(
      new Request(`${ORIGIN}/api/merchant/facts/${id}`, { method: 'PATCH', headers: headers(locale), body: JSON.stringify({ valueText: no }) }),
      {
        params: Promise.resolve({ factId: id }),
      },
    )
    expect(await res.json()).toMatchObject({ valueDisplay: no, editableText: no })
    expect(await stored(id)).toEqual({ value: { t: 'boolean', b: false }, status: 'DRAFT' })
  })

  it.each([
    ['zh-CN', '是'],
    ['en', 'Yes'],
  ] as const)('the %s buyer pages write a yes/no value in the site language', (defaultLocale, yes) => {
    const fact = {
      id: '00000000-0000-4000-8000-000000000001',
      attributeKey: 'sample_available',
      subjectType: 'COMPANY' as const,
      subjectId: null,
      value: { t: 'boolean', b: true },
      status: 'CONFIRMED' as const,
      validUntil: null,
    }
    const input = buildMerchantBuyerPagesInput({
      brandName: 'Acme',
      legalEntityName: 'Acme',
      defaultLocale,
      contactEmail: '',
      industryPack: 'lighting',
      products: [],
      facts: [fact],
    })
    expect(input.factory?.confirmedMetrics.map((m) => m.value)).toEqual([yes])
  })
})
