// Batch 40: the company card saves an address alone; a filled number is still checked.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { GET, PUT } from '@/app/api/company/profile/route'
import { GET as effective } from '@/app/api/notifications/preferences/effective/route'
import { PUT as savePrefs } from '@/app/api/notifications/preferences/route'
import en from '@/app/settings/profile-brand/messages.en.json'
import zh from '@/app/settings/profile-brand/messages.zh-CN.json'
import { PROFILE_NOTIFY_EVENTS, validateCompanyProfileDraft } from '@/app/settings/profile-brand/profile-brand-model'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), session: { tenantId: '', userId: '' } }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => mocks.session, requireSession: async () => mocks.session }))

const ORIGIN = 'https://admin.neutral-host.test'
let tdb: TestDb
const sql = (text: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<Record<string, string>>(text, params)).rows
  })
const put = (body: Record<string, unknown>) =>
  PUT(
    new Request(`${ORIGIN}/api/company/profile`, {
      method: 'PUT',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ companyName: 'Northgate Lighting', registeredAddress: '12 Harbour Road', ...body }),
    }),
  )
const numbers = () =>
  sql("SELECT attribute_key, value->>'n' AS n FROM fact WHERE tenant_id = $1::uuid AND status = 'CONFIRMED' ORDER BY 1", [mocks.session.tenantId])

const draft = { companyName: 'Northgate Lighting', registeredAddress: '12 Harbour Road', employeeCount: '', foundedYear: ' ' }

describe('b40: company profile numbers are optional', () => {
  it('accepts empty numbers and sends them as empty', () => {
    expect(validateCompanyProfileDraft(draft)).toEqual({
      ok: true,
      payload: { companyName: draft.companyName, registeredAddress: draft.registeredAddress, employeeCount: null, foundedYear: null },
    })
  })
  it('still refuses a filled number that is wrong', () => {
    const res = validateCompanyProfileDraft({ ...draft, employeeCount: '0', foundedYear: '1700' })
    expect(res.ok ? [] : Object.keys(res.fieldErrors)).toEqual(['employeeCount', 'foundedYear'])
  })
})

describe('b40: saving the address alone', () => {
  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://fixture.invalid/b40')
    tdb = await createTestDb()
    mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    const [t] = await sql(
      "INSERT INTO tenant (slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ('b40-co','Co','Co','SG','lighting','1.0','ACTIVE') RETURNING id::text AS id",
    )
    const [u] = await sql("INSERT INTO user_account (email,display_name) VALUES ('b40@example.test','o') RETURNING id::text AS id")
    await sql("INSERT INTO membership (tenant_id,user_id,role,status) VALUES ($1::uuid,$2::uuid,'OWNER','ACTIVE')", [t?.id, u?.id])
    mocks.session = { tenantId: String(t?.id), userId: String(u?.id) }
  }, 120_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('records no number for an empty field and keeps a saved one', async () => {
    expect((await put({ employeeCount: null, foundedYear: null })).status).toBe(200)
    expect(await numbers()).toEqual([])
    expect((await put({ employeeCount: 40, foundedYear: null })).status).toBe(200)
    const res = await put({ employeeCount: null, foundedYear: 2011 })
    expect((await res.json()).data?.profile ?? null).toBeDefined()
    expect(await numbers()).toEqual([
      { attribute_key: 'employee_count', n: '40' },
      { attribute_key: 'founded_year', n: '2011' },
    ])
    const read = JSON.stringify(await (await GET()).json())
    expect(read).toContain('"employeeCount":40')
    expect((await put({ employeeCount: 0, foundedYear: null })).status).toBe(400)
  }, 60_000)

  it('stores the bank slip switch', async () => {
    const res = await savePrefs(
      new Request(`${ORIGIN}/api/notifications/preferences`, {
        method: 'PUT',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ preferences: [{ eventType: 'payment.slip_uploaded', channels: ['IN_APP'], digest: false }] }),
      }),
    )
    expect(res.status).toBe(200)
    const read = await effective(new Request(`${ORIGIN}/api/notifications/preferences/effective?eventType=payment.slip_uploaded`))
    expect((await read.json()).preference.channels).toEqual([])
  }, 60_000)
})

describe('b40: the notification matrix', () => {
  it('has a row for the bank slip and says the accept switch covers buyer messages', () => {
    expect(PROFILE_NOTIFY_EVENTS).toContain('payment.slip_uploaded')
    expect(zh.notifications.matrix.events['payment.slip_uploaded']).toBe('买家上传了转账凭证')
    expect(zh.notifications.matrix.events['quote.accepted']).toContain('留言')
    expect(en.notifications.matrix.events['quote.accepted']).toContain('buyer messages')
  })
})
