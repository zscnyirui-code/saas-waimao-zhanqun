// Page item #68 /onboarding/preflight: "Confirm Inquiry Receiving Settings" stores the member's channel choices.
// Real route handlers, migrations and `admin` database entry; only the session cookie is controlled.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => browser.session }))

import { POST as saveEscalation } from '@/app/api/notifications/inquiry-escalation/route'
import { GET as effective } from '@/app/api/notifications/preferences/effective/route'
import { PUT as savePreferences } from '@/app/api/notifications/preferences/route'
import { saveInquiryChannelChoice } from '@/app/onboarding/preflight/preflight-done-model'

const ORIGIN = 'https://admin.neutral-host.test'
const sessions: Record<string, { tenantId: string; userId: string }> = {}
let tdb: TestDb

/** The page's own requests, served by the real handlers */
const send = (async (url: string, init: RequestInit) => {
  const request = new Request(`${ORIGIN}${url}`, { ...init, headers: { ...(init.headers as Record<string, string>), origin: ORIGIN } })
  return url.endsWith('escalation') ? saveEscalation(request) : savePreferences(request)
}) as unknown as typeof fetch

const read = async (who: string) => {
  browser.session = sessions[who] ?? null
  return ((await (await effective(new Request(`${ORIGIN}/x?eventType=inquiry.received`))).json()) as { preference: Record<string, unknown> }).preference
}

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://configured')
  tdb = await createTestDb()
  browser.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const slug of ['acme', 'other']) {
      const tenant = await tx.query<{ id: string }>(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
        [slug],
      )
      const user = await tx.query<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`owner@${slug}.test`])
      const tenantId = tenant.rows[0]?.id as string
      const userId = user.rows[0]?.id as string
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
      sessions[slug] = { tenantId, userId }
    }
  })
}, 120_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  await tdb?.close()
})

describe('#68 confirm inquiry receiving settings', () => {
  it('keeps the channel choices after a reload and leaves the other workspace alone', async () => {
    const before = await read('other')
    browser.session = sessions.acme ?? null
    const saved = await saveInquiryChannelChoice(
      {
        loadedChannels: ['TELEGRAM', 'EMAIL'],
        emailSelected: false,
        emailMode: 'instant',
        webPushSelected: true,
        remindMinutes: 10,
        escalateMinutes: 45,
      },
      new AbortController().signal,
      send,
    )
    expect(saved).toEqual({ channelsSaved: true, timersSaved: true })
    const stored = await read('acme')
    expect(stored.channels).toEqual(['TELEGRAM', 'WEB_PUSH'])
    expect(stored.digest).toBe(false)
    expect(await read('other')).toEqual(before)
  })
})
