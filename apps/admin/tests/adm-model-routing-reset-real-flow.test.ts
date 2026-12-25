// H1-12 /settings/model/routing: a merchant that picked its own model can go back to the platform standard.
// Real rows through the real `admin` database entry, the route handler the page calls, and the model picked for the next AI call.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import * as taskRoute from '@/app/api/model-routing/tasks/[task]/route'
import { readCallableRouting, resolveModels } from '@/server/platform-model-routing'

type Handler = (request: Request, context: { params: Promise<{ task: string }> }) => Promise<Response>

const ORIGIN = 'https://admin.neutral-host.test'
const MODEL_ENV = { AI_GATEWAY_API_KEY: 'x'.repeat(8), AI_GATEWAY_BASE_URL: 'https://model.test', AI_GATEWAY_MODEL: 'sg-default,sg-b,sg-c' }

describe('H1-12 back to the platform standard', () => {
  let tdb: TestDb
  const people: Record<string, { tenantId: string; userId: string }> = {}
  const person = (who: string) => {
    const found = people[who]
    if (!found) throw new Error(who)
    return found
  }
  const db = () => createEntryDb(tdb.appDriver, 'admin')

  const call = async (who: string, method: 'PUT' | 'DELETE', task: string, body: unknown = {}, origin = ORIGIN) => {
    ctx.session = people[who] ?? null
    const handler = (taskRoute as unknown as Partial<Record<string, Handler>>)[method]
    // What Next.js answers when a route file does not export the method
    if (!handler) return { status: 405, body: {} }
    const res = await handler(
      new Request(`${ORIGIN}/api/model-routing/tasks/${task}`, {
        method,
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ task }) },
    )
    return { status: res.status, body: (await res.json()) as Record<string, unknown> }
  }
  const choose = (who: string, task: string, primaryEndpointKey: string, fallbackEndpointKey: string | null = null) =>
    call(who, 'PUT', task, { primaryEndpointKey, fallbackEndpointKey })
  const reset = (who: string, task: string, origin?: string) => call(who, 'DELETE', task, {}, origin)

  /** What the page shows after a reload */
  const shown = async (who: string, task: string) => {
    const route = (await readCallableRouting(db(), person(who), MODEL_ENV)).tasks.find((t) => t.task === task)
    return { source: route?.source, primary: route?.primary?.key ?? null, fallback: route?.fallback?.key ?? null }
  }
  const nextModels = async (who: string) => {
    const resolved = await resolveModels(db(), person(who), 'assistant', MODEL_ENV)
    return resolved.ok ? resolved.candidates.map((c) => c.endpointKey) : resolved.reason
  }
  const asPlatform = async <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  const choices = async (who: string) =>
    (await asPlatform<{ c: string }>('SELECT task_category AS c FROM model_choice WHERE tenant_id = $1::uuid ORDER BY 1', [person(who).tenantId])).map(
      (r) => r.c,
    )
  const resets = async (who: string) =>
    asPlatform<{ actor_id: string; task: string }>(
      "SELECT actor_id::text AS actor_id, metadata->>'task' AS task FROM audit_log WHERE tenant_id = $1::uuid AND action = 'model.choice.reset'",
      [person(who).tenantId],
    )

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    for (const [key, value] of Object.entries(MODEL_ENV)) vi.stubEnv(key, value)
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(db())
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const one = async (sql: string, params: unknown[]) => (await tx.query<{ id: string }>(`${sql} RETURNING id`, params)).rows[0]?.id ?? ''
      const endpoint: Record<string, string> = {}
      for (const key of ['sg-default', 'sg-b', 'sg-c']) {
        endpoint[key] = await one(
          `INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region, allows_personal_data)
           VALUES ($1, 'mistral', $1, 'https://model.test', 'VENDOR', 'SG', false)`,
          [key],
        )
      }
      await tx.query(
        "INSERT INTO model_preset (preset_key, task_category, primary_endpoint_id, fallback_endpoint_id) VALUES ('STANDARD', 'REPLY_DRAFT', $1, $2)",
        [endpoint['sg-default'], endpoint['sg-b']],
      )
      for (const slug of ['acme', 'other']) {
        const tenantId = await one(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
          [slug],
        )
        for (const role of ['OWNER', 'ADMIN', 'EDITOR', 'SALES', 'VIEWER']) {
          const userId = await one('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${role.toLowerCase()}@${slug}.test`])
          await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, userId, role])
          people[`${slug}:${role}`] = { tenantId, userId }
        }
      }
    })
  }, 120_000)

  beforeEach(async () => {
    await asPlatform('DELETE FROM model_choice')
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('drops the own choice: the page shows the platform standard again and the next AI edit calls the default model', async () => {
    expect((await choose('acme:OWNER', 'assistant', 'sg-c', 'sg-b')).status).toBe(200)
    expect((await choose('acme:OWNER', 'reply', 'sg-c')).status).toBe(200)
    expect(await nextModels('acme:OWNER')).toEqual(['sg-c', 'sg-b'])

    expect(await reset('acme:OWNER', 'assistant')).toMatchObject({ status: 200, body: { task: 'assistant' } })
    expect(await shown('acme:OWNER', 'assistant')).toEqual({ source: 'none', primary: null, fallback: null })
    expect(await nextModels('acme:OWNER')).toEqual(['sg-default'])
    // Only the task that was asked for
    expect(await shown('acme:OWNER', 'reply')).toEqual({ source: 'choice', primary: 'sg-c', fallback: null })

    expect((await reset('acme:ADMIN', 'reply')).status).toBe(200)
    expect(await shown('acme:OWNER', 'reply')).toEqual({ source: 'standard', primary: 'sg-default', fallback: 'sg-b' })
  })

  it('clears all three categories behind the check card', async () => {
    expect((await choose('acme:OWNER', 'check', 'sg-c')).status).toBe(200)
    expect(await choices('acme:OWNER')).toEqual(['CHECK_CLAIM_SCAN', 'CHECK_GATE', 'CHECK_SPAM_FILTER'])
    expect((await reset('acme:OWNER', 'check')).status).toBe(200)
    expect(await choices('acme:OWNER')).toEqual([])
  })

  it('leaves the same choice of another merchant alone', async () => {
    expect((await choose('acme:OWNER', 'assistant', 'sg-b')).status).toBe(200)
    expect((await choose('other:OWNER', 'assistant', 'sg-c')).status).toBe(200)
    expect((await reset('acme:OWNER', 'assistant')).status).toBe(200)
    expect(await shown('other:OWNER', 'assistant')).toEqual({ source: 'choice', primary: 'sg-c', fallback: null })
    expect(await nextModels('other:OWNER')).toEqual(['sg-c'])
  })

  it('repeating the request succeeds and records the reset once', async () => {
    const before = (await resets('acme:OWNER')).length
    expect((await choose('acme:OWNER', 'assistant', 'sg-b')).status).toBe(200)
    expect((await reset('acme:OWNER', 'assistant')).status).toBe(200)
    expect((await reset('acme:OWNER', 'assistant')).status).toBe(200)
    const after = await resets('acme:OWNER')
    expect(after).toHaveLength(before + 1)
    expect(after).toContainEqual({ actor_id: person('acme:OWNER').userId, task: 'assistant' })
  })

  it('refuses everyone but an owner or admin, another origin and an unknown task, and keeps the choice', async () => {
    expect((await choose('acme:OWNER', 'assistant', 'sg-b')).status).toBe(200)
    for (const role of ['EDITOR', 'SALES', 'VIEWER']) {
      expect(await reset(`acme:${role}`, 'assistant'), role).toMatchObject({ status: 403, body: { code: 'forbidden' } })
    }
    expect(await reset('nobody', 'assistant')).toMatchObject({ status: 401, body: { code: 'unauthenticated' } })
    expect((await reset('acme:OWNER', 'assistant', 'https://evil.test')).status).toBe(403)
    expect(await reset('acme:OWNER', 'made-up')).toMatchObject({ status: 404, body: { code: 'not_found' } })
    expect(await shown('acme:OWNER', 'assistant')).toEqual({ source: 'choice', primary: 'sg-b', fallback: null })
  })
})
