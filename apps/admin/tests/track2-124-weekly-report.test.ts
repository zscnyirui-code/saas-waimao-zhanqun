// Page item #124 /site/share-preview: weekly report recipients and on/off are stored per workspace and the test email
// carries that workspace's own numbers. Real handlers, migrations and `admin` database entry; only the mail provider is faked.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session }))

import { GET, PUT } from '@/app/api/merchant/analytics/weekly-report/route'
import { POST as sendTest } from '@/app/api/merchant/analytics/weekly-report/send-test/route'
import { normalizeWeeklyConfigFromPayload, resolveWeeklyTestSendOutcome } from '@/app/site/share-preview/share-preview-model'

const ORIGIN = 'https://admin.neutral-host.test'

describe('#124 weekly report settings', () => {
  let tdb: TestDb
  const who: Record<string, { tenantId: string; userId: string }> = {}
  const req = (method: string, recipients: string[], enabled = true) =>
    new Request(`${ORIGIN}/x`, {
      method,
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ enabled, locale: 'en', recipients }),
    })
  const config = async () => normalizeWeeklyConfigFromPayload(await (await GET()).json())

  beforeAll(async () => {
    tdb = await createTestDb()
    env.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const slug of ['acme', 'other']) {
        const t = await tx.query<{ id: string }>(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
          [slug],
        )
        for (const role of ['OWNER', 'SALES']) {
          const email = `${role.toLowerCase()}@${slug}.test`
          const u = await tx.query<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [email])
          await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [t.rows[0]?.id, u.rows[0]?.id, role])
          who[`${slug}:${role}`] = { tenantId: String(t.rows[0]?.id), userId: String(u.rows[0]?.id) }
        }
      }
    })
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('keeps the saved recipients and switch after a reload, members only', async () => {
    env.session = who['acme:OWNER'] ?? null
    expect(await config()).toMatchObject({ enabled: true, recipients: ['owner@acme.test'] })
    expect((await PUT(req('PUT', ['owner@other.test']))).status).toBe(422)
    expect((await PUT(req('PUT', ['owner@acme.test', 'Sales@acme.test'], false))).status).toBe(200)
    expect(await config()).toMatchObject({ enabled: false, recipients: ['owner@acme.test', 'sales@acme.test'] })

    env.session = who['other:OWNER'] ?? null
    expect(await config()).toMatchObject({ enabled: true, recipients: ['owner@other.test'] })
    env.session = who['acme:SALES'] ?? null
    expect((await GET()).status).toBe(403)
    expect((await PUT(req('PUT', []))).status).toBe(403)
  })

  it('reports no send without a mail provider and sends through it when configured', async () => {
    env.session = who['acme:OWNER'] ?? null
    vi.stubEnv('RESEND_API_KEY', '')
    const dry = await sendTest(req('POST', ['owner@acme.test']))
    expect(resolveWeeklyTestSendOutcome(dry.status, await dry.json())).toMatchObject({ kind: 'unconnected_preview', summary: { inquiriesCount: 0 } })

    const mail = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', mail)
    vi.stubEnv('RESEND_API_KEY', 'test-only')
    const sent = await sendTest(req('POST', ['owner@acme.test', 'sales@acme.test']))
    expect(resolveWeeklyTestSendOutcome(sent.status, await sent.json())).toMatchObject({ kind: 'sent', recipientCount: 2 })
    expect(mail).toHaveBeenCalledTimes(2)
  })
})
