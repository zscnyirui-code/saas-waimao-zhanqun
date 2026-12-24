// Page item #46 /login/recover: a signed-out member who lost both factors files a recovery request. Real handler, migrations and `admin` database entry.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const server = vi.hoisted(() => ({ getDb: vi.fn(), sendMail: vi.fn(async () => true) }))
vi.mock('@/server/db', () => ({ getDb: server.getDb }))
vi.mock('@/server/verification-mail', () => ({ isVerificationMailConfigured: () => true, sendMail: server.sendMail }))

import { POST } from '@/app/api/account/recovery/appeals/route'
import { classifyAppealSubmitResponse } from '@/app/login/recover/factor-recovery-model'

const ORIGIN = 'https://admin.neutral-host.test'

describe('#46 account recovery request', () => {
  let tdb: TestDb
  const submit = async (over: Record<string, string> = {}, origin = ORIGIN) => {
    const res = await POST(
      new Request(`${ORIGIN}/api/account/recovery/appeals`, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({
          workspaceIdentifier: 'acme',
          accountEmail: 'owner@acme.test',
          businessDocumentNumber: '91440300MA5F8K2X9L',
          alternateContact: 'backup@acme.test',
          ...over,
        }),
      }),
    )
    return { status: res.status, body: await res.json() }
  }
  const rows = <T extends Record<string, unknown>>(sql: string): Promise<T[]> =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql)).rows
    })
  const tickets = () =>
    rows<{ slug: string; status: string; messages: number }>(
      `SELECT t.slug, k.status, (SELECT count(*)::int FROM ticket_message m WHERE m.ticket_id = k.id) AS messages
         FROM ticket k JOIN tenant t ON t.id = k.tenant_id WHERE k.category = 'ACCOUNT_RECOVERY'`,
    )

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    server.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [slug, email, role] of [
        ['acme', 'owner@acme.test', 'OWNER'],
        ['acme', 'admin@acme.test', 'ADMIN'],
        ['acme', 'sales@acme.test', 'SALES'],
        ['other', 'owner@other.test', 'OWNER'],
      ]) {
        await tx.query(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') ON CONFLICT (slug) DO NOTHING`,
          [slug],
        )
        await tx.query('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [email])
        await tx.query(
          "INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, $3, 'ACTIVE' FROM tenant t, user_account u WHERE t.slug = $1 AND u.email = $2",
          [slug, email, role],
        )
      }
    })
  }, 120_000)
  beforeEach(() => server.sendMail.mockClear())
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('answers the same for an unknown account, an unknown workspace and somebody else’s workspace, and records nothing', async () => {
    for (const over of [
      ['accountEmail', 'nobody@acme.test'],
      ['workspaceIdentifier', 'missing'],
      ['workspaceIdentifier', 'other'],
    ] as const) {
      const { status, body } = await submit({ [over[0]]: over[1] })
      expect(status).toBe(201)
      expect(body).toEqual({
        ok: true,
        ticketCode: expect.stringMatching(/^APL-[A-F0-9]{6}$/),
        cooldownRemainingSec: 259_200,
        notificationChannel: 'in_app_and_email',
      })
    }
    expect(await tickets()).toEqual([])
    expect(server.sendMail).not.toHaveBeenCalled()
  })

  it('opens one ticket in the right workspace and alerts its owners and admins only', async () => {
    const first = await submit({ workspaceIdentifier: 'Acme', accountEmail: 'Owner@acme.test' })
    expect(first.status).toBe(201)
    expect(classifyAppealSubmitResponse({ httpStatus: first.status, payload: first.body })).toMatchObject({
      outcome: 'cooldown_hold',
      receipt: { ticketCode: first.body.ticketCode, cooldownRemainingSec: 259_200 },
    })
    expect(await tickets()).toEqual([{ slug: 'acme', status: 'OPEN', messages: 1 }])
    const alerted = await rows<{ email: string; event_type: string }>(
      'SELECT u.email, n.event_type FROM notification n JOIN user_account u ON u.id = n.user_id ORDER BY u.email',
    )
    expect(alerted).toEqual([
      { email: 'admin@acme.test', event_type: 'security.alert' },
      { email: 'owner@acme.test', event_type: 'security.alert' },
    ])
    expect(server.sendMail).toHaveBeenCalledTimes(2)
  })

  it('keeps a repeat in the same ticket and adds a corrected document number to it', async () => {
    const again = await submit()
    expect(await tickets()).toEqual([{ slug: 'acme', status: 'OPEN', messages: 1 }])
    const corrected = await submit({ businessDocumentNumber: '91440300MA5F8K2X9M' })
    expect(corrected.body).toEqual(again.body)
    expect(await tickets()).toEqual([{ slug: 'acme', status: 'OPEN', messages: 2 }])
    expect(server.sendMail).not.toHaveBeenCalled()
  })

  it('refuses incomplete input and other sites', async () => {
    expect((await submit({ businessDocumentNumber: '' })).status).toBe(400)
    expect((await submit({}, 'https://elsewhere.test')).status).toBe(403)
  })
})
