// Page item #101: the saved choice decides which model the editor's AI edit calls, on real rows and a stubbed provider.
import type { PageData } from '@platform/sitespec'
import { coreRegistry } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { proposeEditorAiEdit } from '@/server/ai-proposer'
import { readCallableRouting, saveCallableChoice } from '@/server/platform-model-routing'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const CN = 'https://api.deepseek.com/v1'
const fakeValue = 'x'.repeat(8)
const env = { AI_GATEWAY_API_KEY: fakeValue, AI_GATEWAY_BASE_URL: CN, AI_GATEWAY_MODEL: 'deepseek-chat,deepseek-reasoner' }
const page = {
  root: { props: { title: 'Home', description: 'd' } },
  content: [{ type: 'Hero', props: { ...structuredClone(coreRegistry.get('Hero')?.defaults ?? {}), id: 'hero-1' } }],
} as unknown as PageData

describe('#101 the chosen model is the one called', () => {
  let tdb: TestDb
  const people: Record<string, { tenantId: string; userId: string }> = {}
  const called: string[] = []
  let broken = ''
  const asPlatform = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return tx.query<T>(sql, params)
    })
  const db = () => createEntryDb(tdb.appDriver, 'admin')
  const person = (who: string) => {
    const found = people[who]
    if (!found) throw new Error(who)
    return found
  }
  const edit = async (who: string) => {
    called.length = 0
    const res = await proposeEditorAiEdit({ db: db(), session: person(who), page, instruction: 'Change the headline to LED', locale: 'en', env })
    if (!res.ok) throw new Error('refused')
    return res.mode === 'gateway'
      ? { mode: res.mode, key: res.endpointKey, called: [...called] }
      : { mode: res.mode, reason: res.fallbackReason, called: [...called] }
  }
  const records = async (who: string) =>
    (
      await asPlatform<{ key: string; status: string }>(
        'SELECT e.key, c.status FROM model_call c JOIN model_endpoint e ON e.id = c.endpoint_id WHERE c.tenant_id = $1 ORDER BY c.created_at',
        [person(who).tenantId],
      )
    ).rows.map((r) => `${r.key}:${r.status}`)
  const sign = (who: string) =>
    asPlatform(
      "INSERT INTO cn_processing_consent (tenant_id, doc_version, data_levels, providers, signed_by) VALUES ($1, '1.3', '{INTERNAL,PERSONAL}', '{deepseek}', $2)",
      [person(who).tenantId, person(who).userId],
    )

  beforeAll(async () => {
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      const { model } = JSON.parse(init.body) as { model: string }
      called.push(model)
      if (model === broken) return new Response('down', { status: 503 })
      const content = JSON.stringify({ ops: [{ op: 'replace', path: '/content/0/props/headline', value: 'LED' }], summary: 's' })
      return Response.json({ choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 5 } })
    })
    tdb = await createTestDb()
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const one = async (sql: string, params: unknown[]) => (await tx.query<{ id: string }>(`${sql} RETURNING id`, params)).rows[0]?.id ?? ''
      for (const slug of ['acme', 'other']) {
        const tenantId = await one(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
          [slug],
        )
        const userId = await one('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`owner@${slug}.test`])
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
        people[slug] = { tenantId, userId }
      }
    })
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  it('never calls a mainland model without consent, registered or not', async () => {
    expect(await edit('acme')).toEqual({ mode: 'sandbox', reason: 'model_not_allowed', called: [] })
    for (const model of ['deepseek-chat', 'deepseek-reasoner']) {
      await asPlatform(
        "INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region, allows_personal_data) VALUES ($1, 'deepseek', $1, $2, 'VENDOR', 'CN', false)",
        [model, CN],
      )
    }
    expect(await edit('acme')).toEqual({ mode: 'sandbox', reason: 'model_not_allowed', called: [] })
  })

  it('calls the default, then the saved choice, and records which one; another merchant keeps the default', async () => {
    await sign('acme')
    await sign('other')
    expect(await edit('acme')).toEqual({ mode: 'gateway', key: 'deepseek-chat', called: ['deepseek-chat'] })
    await saveCallableChoice(db(), person('acme'), 'assistant', 'deepseek-reasoner', 'deepseek-chat', env)
    expect(await edit('acme')).toEqual({ mode: 'gateway', key: 'deepseek-reasoner', called: ['deepseek-reasoner'] })
    expect(await edit('other')).toEqual({ mode: 'gateway', key: 'deepseek-chat', called: ['deepseek-chat'] })
    broken = 'deepseek-reasoner'
    expect(await edit('acme')).toEqual({ mode: 'gateway', key: 'deepseek-chat', called: ['deepseek-reasoner', 'deepseek-chat'] })
    broken = ''
    expect(await records('acme')).toEqual(['deepseek-chat:OK', 'deepseek-reasoner:OK', 'deepseek-chat:FALLBACK_OK'])
    expect(await records('other')).toEqual(['deepseek-chat:OK'])
  })

  it('stops after consent is withdrawn', async () => {
    await asPlatform('UPDATE cn_processing_consent SET revoked_at = now(), revoked_by = signed_by WHERE tenant_id = $1', [person('acme').tenantId])
    expect(await edit('acme')).toEqual({ mode: 'sandbox', reason: 'model_not_allowed', called: [] })
  })

  it('lists only models the platform can call', async () => {
    const options = async (with_: Record<string, string>) =>
      (await readCallableRouting(db(), person('other'), with_)).tasks.find((t) => t.task === 'assistant')?.options.map((o) => o.key)
    expect(await options(env)).toEqual(['deepseek-chat', 'deepseek-reasoner'])
    expect(await options({ ...env, AI_GATEWAY_MODEL: 'deepseek-chat' })).toEqual(['deepseek-chat'])
    expect(await options({})).toEqual([])
  })
})
