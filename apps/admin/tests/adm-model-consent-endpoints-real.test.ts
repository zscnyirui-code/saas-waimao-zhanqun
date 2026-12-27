// /settings/model/consent names only the mainland China models that are registered and callable, never a made-up one.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { GET, POST } from '@/app/api/model-consent/route'
import { buildConsentAccountSummary, resolveModelConsentFromHttp } from '@/app/settings/model/consent/model-consent-model'
import { ModelConsentWorkbench } from '@/app/settings/model/consent/model-consent-workbench'

const ORIGIN = 'https://admin.neutral-host.test'

describe('models named on the consent page', () => {
  let tdb: TestDb
  const owner = { tenantId: '', userId: '' }

  const shown = async (res: Response) => {
    const resolved = resolveModelConsentFromHttp(res.status, await res.json())
    if (resolved.kind !== 'ready') throw new Error(resolved.kind)
    return resolved.snapshot
  }
  const page = (snapshot: Awaited<ReturnType<typeof shown>>) =>
    renderToStaticMarkup(
      createElement(ModelConsentWorkbench, {
        locale: 'en',
        accountSummary: buildConsentAccountSummary({ rawTenantId: owner.tenantId, rawUserId: owner.userId, locale: 'en' }),
        initialSnapshot: snapshot,
        autoFetch: false,
      }),
    )
  const codes = (snapshot: Awaited<ReturnType<typeof shown>>) => Object.fromEntries(snapshot.affectedTasks.map((t) => [t.taskKey, t.domesticEndpointCode]))

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('AI_GATEWAY_API_KEY', 'x'.repeat(8))
    vi.stubEnv('AI_GATEWAY_BASE_URL', 'https://model.test')
    vi.stubEnv('AI_GATEWAY_MODEL', 'cn-text')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const one = async (sql: string, params: unknown[]) => (await tx.query<{ id: string }>(`${sql} RETURNING id`, params)).rows[0]?.id ?? ''
      owner.tenantId = await one(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ('acme', 'acme', 'acme', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [],
      )
      owner.userId = await one("INSERT INTO user_account (email, display_name) VALUES ('owner@acme.test', 'Owner')", [])
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [owner.tenantId, owner.userId])
    })
    ctx.session = owner
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('names no model when none is registered, before and after signing', async () => {
    const before = await shown(await GET())
    expect(Object.values(codes(before))).toEqual(Array(7).fill(''))
    const signed = await shown(
      await POST(
        new Request(`${ORIGIN}/api/model-consent`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify({ version: '1.3', acknowledged: true }),
        }),
      ),
    )
    expect(signed.state).toBe('signed')
    expect(Object.values(codes(signed))).toEqual(Array(7).fill(''))
    const html = page(signed)
    expect(html).not.toMatch(/DeepSeek-V3-Enterprise|Wanx-/)
    expect(html).toContain('None available')
  })

  it('names the registered model for the tasks it can serve', async () => {
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region, allows_personal_data)
         VALUES ('cn-text', 'deepseek', 'cn-text', 'https://model.test', 'VENDOR', 'CN', true),
                ('cn-elsewhere', 'deepseek', 'cn-elsewhere', 'https://other.test', 'VENDOR', 'CN', true)`,
      )
    })
    const after = await shown(await GET())
    const name = 'cn-text (deepseek, CN)'
    expect(codes(after)).toEqual({ site: name, assistant: name, reply: name, chat: name, image: '', video: '', check: name })
    expect(page(after)).toContain(name)
  })
})
