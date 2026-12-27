// H1-12 /settings/model/routing: a merchant that picked its own model can go back to the platform standard.
// Real rows through the real `admin` database entry, the route handler the page calls, and the model picked for the next AI call.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import * as presetRoute from '@/app/api/model-routing/preset/route'
import { readModelPresets } from '@/server/model-presets-pg'
import { readCallableRouting, resolveModels } from '@/server/platform-model-routing'

type Handler = (request: Request, context: { params: Promise<{ task: string }> }) => Promise<Response>

const ORIGIN = 'https://admin.neutral-host.test'
const MODEL_ENV = { AI_GATEWAY_API_KEY: 'x'.repeat(8), AI_GATEWAY_BASE_URL: 'https://model.test', AI_GATEWAY_MODEL: 'sg-default,sg-b,sg-c' }

describe('H1-12 the Standard and High quality presets', () => {
  let tdb: TestDb
  const people: Record<string, { tenantId: string; userId: string }> = {}
  const person = (who: string) => {
    const found = people[who]
    if (!found) throw new Error(who)
    return found
  }
  const db = () => createEntryDb(tdb.appDriver, 'admin')

  const apply = async (who: string, preset: string, origin = ORIGIN) => {
    ctx.session = people[who] ?? null
    const res = await presetRoute.POST(
      new Request(`${ORIGIN}/api/model-routing/preset`, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ preset }),
      }),
    )
    return { status: res.status, body: (await res.json()) as Record<string, unknown> }
  }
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
      await tx.query("INSERT INTO model_preset (preset_key, task_category, primary_endpoint_id) VALUES ('HIGH_QUALITY', 'SITE_EDIT_ASSISTANT', $1)", [
        endpoint['sg-c'],
      ])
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

  const audits = async (who: string) =>
    (
      await asPlatform<{ preset: string }>("SELECT metadata->>'preset' AS preset FROM audit_log WHERE tenant_id = $1::uuid AND action = 'model.preset.apply'", [
        person(who).tenantId,
      ])
    ).map((r) => r.preset)

  it('applies a preset in one request, replaces the own choices and records it once', async () => {
    expect(await apply('acme:OWNER', 'HIGH_QUALITY')).toMatchObject({ status: 200, body: { preset: 'HIGH_QUALITY' } })
    expect(await shown('acme:OWNER', 'assistant')).toEqual({ source: 'choice', primary: 'sg-c', fallback: null })
    expect(await nextModels('acme:OWNER')).toEqual(['sg-c'])
    // Categories the preset leaves out follow the standard
    expect(await shown('acme:OWNER', 'reply')).toEqual({ source: 'standard', primary: 'sg-default', fallback: 'sg-b' })
    expect((await apply('acme:ADMIN', 'STANDARD')).status).toBe(200)
    expect(await choices('acme:OWNER')).toEqual(['REPLY_DRAFT'])
    expect((await apply('acme:ADMIN', 'STANDARD')).body).toMatchObject({ changed: false })
    expect((await audits('acme:OWNER')).sort()).toEqual(['HIGH_QUALITY', 'STANDARD'])
    expect(await choices('other:OWNER')).toEqual([])
  })

  it('refuses other roles, another origin and an unknown preset', async () => {
    for (const role of ['EDITOR', 'SALES', 'VIEWER']) expect((await apply(`acme:${role}`, 'STANDARD')).status, role).toBe(403)
    expect((await apply('nobody', 'STANDARD')).status).toBe(401)
    expect((await apply('acme:OWNER', 'STANDARD', 'https://evil.test')).status).toBe(403)
    expect((await apply('acme:OWNER', 'CHEAP')).status).toBe(400)
    expect(await choices('acme:OWNER')).toEqual([])
  })

  it('lists the models of each preset, and says a preset without models cannot be applied', async () => {
    const view = await readModelPresets(db(), person('acme:OWNER'), MODEL_ENV)
    expect(view.find((p) => p.preset === 'HIGH_QUALITY')).toMatchObject({
      available: true,
      models: [{ category: 'SITE_EDIT_ASSISTANT', primary: expect.stringContaining('sg-c') }],
    })
    await asPlatform("DELETE FROM model_preset WHERE preset_key = 'HIGH_QUALITY'")
    expect((await readModelPresets(db(), person('acme:OWNER'), MODEL_ENV))[1]).toEqual({
      preset: 'HIGH_QUALITY',
      available: false,
      inUse: false,
      models: [],
    })
    expect(await apply('acme:OWNER', 'HIGH_QUALITY')).toMatchObject({ status: 409, body: { reason: 'preset_unavailable' } })
  })
})
