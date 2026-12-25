// Page item #101 /settings/model/routing: real rows through the real `admin` database entry, handler and page reader.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { PUT } from '@/app/api/model-routing/tasks/[task]/route'
import { readModelRouting } from '@/server/model-routing-pg'

const ORIGIN = 'https://admin.neutral-host.test'

describe('#101 model routing per task', () => {
  let tdb: TestDb
  const people: Record<string, { tenantId: string; userId: string }> = {}

  const save = async (who: string, task: string, primaryEndpointKey: string, fallbackEndpointKey: string | null = null) => {
    ctx.session = people[who] ?? null
    const res = await PUT(
      new Request(`${ORIGIN}/api/model-routing/tasks/${task}`, {
        method: 'PUT',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ primaryEndpointKey, fallbackEndpointKey }),
      }),
      { params: Promise.resolve({ task }) },
    )
    return { status: res.status, body: (await res.json()) as { reason?: string } }
  }
  const shown = async (who: string, task: string) => {
    const session = people[who]
    if (!session) throw new Error(who)
    const view = await readModelRouting(createEntryDb(tdb.appDriver, 'admin'), session)
    const route = view.tasks.find((t) => t.task === task)
    if (!route) throw new Error(task)
    return { canEdit: view.canEdit, source: route.source, primary: route.primary?.key, fallback: route.fallback?.key, options: route.options }
  }
  const asPlatform = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return tx.query<T>(sql, params)
    })
  const choiceRows = async () => Number((await asPlatform<{ n: number }>('SELECT count(*)::int AS n FROM model_choice')).rows[0]?.n)

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    const fakeValue = 'x'.repeat(8)
    vi.stubEnv('AI_GATEWAY_API_KEY', fakeValue)
    vi.stubEnv('AI_GATEWAY_BASE_URL', 'https://model.test')
    vi.stubEnv('AI_GATEWAY_MODEL', 'sg-a,sg-b,cn-a,us-r')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const one = async (sql: string, params: unknown[]) => (await tx.query<{ id: string }>(`${sql} RETURNING id`, params)).rows[0]?.id ?? ''
      await tx.query(
        "INSERT INTO provider_policy (provider, display_name, criteria, supported_countries, rule_version) VALUES ('anthropic', 'Anthropic', '{USER_LOCATION}', '{MY}', '1')",
      )
      for (const [key, provider, region] of [
        ['sg-a', 'dashscope_intl', 'SG'],
        ['sg-b', 'mistral', 'SG'],
        ['cn-a', 'deepseek', 'CN'],
        ['us-r', 'anthropic', 'US'],
      ]) {
        await tx.query(
          "INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region, allows_personal_data) VALUES ($1, $2, $1, 'https://model.test', 'VENDOR', $3, false)",
          [key, provider, region],
        )
      }
      for (const slug of ['acme', 'other']) {
        const tenantId = await one(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
          [slug],
        )
        for (const role of ['OWNER', 'ADMIN', 'SALES']) {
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

  it('saves a choice that a reload shows, only for this merchant', async () => {
    expect(await shown('acme:OWNER', 'reply')).toMatchObject({ source: 'none', primary: undefined, canEdit: true })
    expect((await save('acme:OWNER', 'reply', 'sg-a', 'sg-b')).status).toBe(200)
    expect(await shown('acme:OWNER', 'reply')).toMatchObject({ source: 'choice', primary: 'sg-a', fallback: 'sg-b' })
    expect((await save('acme:ADMIN', 'reply', 'sg-b')).status).toBe(200)
    expect(await shown('acme:SALES', 'reply')).toMatchObject({ canEdit: false, primary: 'sg-b', fallback: undefined })
    expect(await shown('other:OWNER', 'reply')).toMatchObject({ source: 'none', primary: undefined })
  })

  it('the check card covers the three check categories', async () => {
    expect((await save('acme:OWNER', 'check', 'sg-a')).status).toBe(200)
    expect(await choiceRows()).toBe(4)
  })

  it('refuses without writing anything', async () => {
    const before = await choiceRows()
    expect((await save('acme:SALES', 'chat', 'sg-a')).status).toBe(403)
    expect((await save('nobody', 'chat', 'sg-a')).status).toBe(401)
    expect((await save('acme:OWNER', 'chat', '')).status).toBe(400)
    expect((await save('acme:OWNER', 'chat', 'sg-a', 'sg-a')).status).toBe(400)
    expect(await save('acme:OWNER', 'chat', 'made-up')).toMatchObject({ status: 409, body: { reason: 'endpoint_unavailable' } })
    expect(await save('acme:OWNER', 'chat', 'cn-a')).toMatchObject({ status: 409, body: { reason: 'consent_required' } })
    expect(await save('acme:OWNER', 'chat', 'sg-a', 'us-r')).toMatchObject({ status: 409, body: { reason: 'eligibility_required' } })
    expect(await save('acme:OWNER', 'image', 'sg-a')).toMatchObject({ status: 409, body: { reason: 'endpoint_unavailable' } })
    expect(await choiceRows()).toBe(before)
  })

  it('accepts a mainland model once this merchant has signed consent', async () => {
    const owner = people['acme:OWNER']
    await asPlatform(
      "INSERT INTO cn_processing_consent (tenant_id, doc_version, data_levels, providers, signed_by) VALUES ($1, '1.3', '{INTERNAL,PERSONAL}', '{deepseek}', $2)",
      [owner?.tenantId, owner?.userId],
    )
    expect((await save('acme:OWNER', 'chat', 'cn-a')).status).toBe(200)
    expect((await save('other:OWNER', 'chat', 'cn-a')).status).toBe(409)
  })
})
