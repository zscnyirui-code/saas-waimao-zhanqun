// Page item #99 /settings/model/consent: real rows through the real `admin` database entry, handlers and page model.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { GET, POST } from '@/app/api/model-consent/route'
import { POST as WITHDRAW } from '@/app/api/model-consent/withdraw/route'
import { resolveModelConsentFromHttp } from '@/app/settings/model/consent/model-consent-model'
import { normalizeDomesticConsent } from '@/app/settings/model/model-routing-overview-model'
import { readConsentForOverview } from '@/server/model-consent-overview'

const ORIGIN = 'https://admin.neutral-host.test'

describe('#99 domestic processing consent', () => {
  let tdb: TestDb
  const people: Record<string, { tenantId: string; userId: string }> = {}

  const post = (who: string, handler: typeof POST, path: string, body: unknown) => {
    ctx.session = people[who] ?? null
    return handler(new Request(ORIGIN + path, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) }))
  }
  const sign = (who: string, version = '1.3', acknowledged = true) => post(who, POST, '/api/model-consent', { version, acknowledged, providers: ['evil'] })
  const withdraw = (who: string, version = '1.3') => post(who, WITHDRAW, '/api/model-consent/withdraw', { version })
  const shown = async (who: string) => {
    ctx.session = people[who] ?? null
    const res = await GET()
    const resolved = resolveModelConsentFromHttp(res.status, await res.json())
    if (resolved.kind !== 'ready') throw new Error(resolved.kind)
    return resolved.snapshot
  }
  const asPlatform = (sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return tx.query<{ n: number }>(sql, params)
    })
  const count = async (from: string) => Number((await asPlatform(`SELECT count(*)::int AS n FROM ${from}`)).rows[0]?.n)

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const one = async (sql: string, params: unknown[]) => (await tx.query<{ id: string }>(`${sql} RETURNING id`, params)).rows[0]?.id ?? ''
      for (const slug of ['acme', 'other']) {
        const tenantId = await one(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
          [slug],
        )
        for (const role of ['OWNER', 'ADMIN', 'VIEWER']) {
          const userId = await one('INSERT INTO user_account (email, display_name) VALUES ($1, $2)', [`${role.toLowerCase()}@${slug}.test`, `${role} ${slug}`])
          await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, userId, role])
          people[`${slug}:${role}`] = { tenantId, userId }
        }
      }
    })
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('keeps a signature, shows it to colleagues, and never to another merchant', async () => {
    expect((await shown('acme:OWNER')).state).toBe('unsigned')
    expect((await sign('acme:OWNER', '1.2')).status).toBe(409)
    expect((await sign('acme:OWNER', '1.3', false)).status).toBe(400)
    expect((await sign('acme:OWNER')).status).toBe(200)
    expect((await sign('acme:OWNER')).status).toBe(200)
    expect(await count('cn_processing_consent')).toBe(1)
    expect(await shown('acme:OWNER')).toMatchObject({
      state: 'signed',
      signedVersion: '1.3',
      signerDisplay: 'OWNER acme',
      coveredProviders: ['deepseek', 'dashscope'],
      tenantTimeZone: 'Asia/Kuala_Lumpur',
      access: { canWithdraw: true },
    })
    expect(await shown('acme:VIEWER')).toMatchObject({ state: 'signed', signerDisplay: 'OWNER acme', access: { canSign: false, canWithdraw: false } })
    expect((await shown('other:OWNER')).state).toBe('unsigned')
  })

  it('refuses everyone but the owner', async () => {
    for (const who of ['acme:ADMIN', 'acme:VIEWER']) {
      expect((await sign(who)).status).toBe(403)
      expect((await withdraw(who)).status).toBe(403)
    }
    expect((await withdraw('nobody')).status).toBe(401)
    expect((await withdraw('other:OWNER')).status).toBe(409)
    expect((await shown('acme:OWNER')).state).toBe('signed')
  })

  it('withdraws, stays withdrawn, and can be signed again', async () => {
    expect((await withdraw('acme:OWNER')).status).toBe(200)
    expect((await withdraw('acme:OWNER')).status).toBe(200)
    expect(await shown('acme:OWNER')).toMatchObject({ state: 'revoked', revokedByDisplay: 'OWNER acme', access: { canSign: true } })
    expect((await sign('acme:OWNER')).status).toBe(200)
    expect((await shown('acme:OWNER')).state).toBe('signed')
    expect(await count("audit_log WHERE action LIKE 'model.consent.%'")).toBe(3)
  })

  it('re-signing replaces an older version', async () => {
    const owner = people['other:OWNER']
    await asPlatform(
      "INSERT INTO cn_processing_consent (tenant_id, doc_version, data_levels, providers, signed_by) VALUES ($1, '1.2', '{INTERNAL}', '{deepseek}', $2)",
      [owner?.tenantId, owner?.userId],
    )
    expect((await shown('other:OWNER')).state).toBe('upgrade_required')
    expect((await sign('other:OWNER')).status).toBe(200)
    expect(await shown('other:OWNER')).toMatchObject({ state: 'signed', signedVersion: '1.3' })
    expect(await count('cn_processing_consent WHERE revoked_at IS NULL')).toBe(2)
  })

  it('#98 overview shows the same real record, per merchant', async () => {
    const overview = async (who: string) => {
      const session = people[who]
      if (!session) throw new Error(who)
      return normalizeDomesticConsent(await readConsentForOverview(session, 'en'))
    }
    expect(await overview('acme:OWNER')).toMatchObject({
      state: 'SIGNED_CURRENT',
      requiredVersion: 'v1.3',
      signedVersion: 'v1.3',
      signerDisplay: 'OWNER acme',
      signedAtDisplay: expect.stringContaining('Asia/Kuala_Lumpur'),
      legalTemplateReady: true,
      isActiveCurrent: true,
    })
    expect((await withdraw('acme:OWNER')).status).toBe(200)
    expect(await overview('acme:VIEWER')).toMatchObject({ state: 'REVOKED', revokedByDisplay: 'OWNER acme', isOwner: false, isActiveCurrent: false })
    expect(await overview('other:OWNER')).toMatchObject({ state: 'SIGNED_CURRENT', signerDisplay: 'OWNER other' })
  })
})
