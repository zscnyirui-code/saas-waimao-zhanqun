// Page item #100 /settings/model: with a database it shows the workspace's real routing and consent, no sample catalog.
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ requireSession: async () => ctx.session }))
vi.mock('@/server/demo-workspace-guard', () => ({ isUnprovisionedLocalDemoSession: async () => false }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: unknown }) => children }))

import SettingsModelPage from '@/app/settings/model/page'

describe('#100 model overview', () => {
  let tdb: TestDb

  beforeAll(async () => {
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const one = async (sql: string, params: unknown[]) => (await tx.query<{ id: string }>(`${sql} RETURNING id`, params)).rows[0]?.id ?? ''
      const tenantId = await one(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        ['acme'],
      )
      const userId = await one('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', ['owner@acme.test'])
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
      const endpoint = await one(
        `INSERT INTO model_endpoint (key, provider, model, base_url, hosting, data_region, allows_personal_data)
         VALUES ('model-a', 'mistral', 'model-a', 'https://model.test', 'VENDOR', 'SG', false)`,
        [],
      )
      await tx.query("INSERT INTO model_choice (tenant_id, task_category, primary_endpoint_id) VALUES ($1, 'SITE_EDIT_ASSISTANT', $2)", [tenantId, endpoint])
      ctx.session = { tenantId, userId }
    })
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('AI_GATEWAY_BASE_URL', 'https://model.test')
    vi.stubEnv('AI_GATEWAY_MODEL', 'model-a')
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  const render = async () => renderToStaticMarkup(await SettingsModelPage())

  it('shows the saved choice and the consent state, and says so when nothing can be called', async () => {
    vi.stubEnv('AI_GATEWAY_API_KEY', 'x'.repeat(8))
    const html = await render()
    expect(html).toContain('Your choice: model-a (mistral, SG)')
    expect(html).toContain('data-consent-state="UNSIGNED"')
    expect(html).toContain('href="/settings/model/routing"')
    expect(html).not.toMatch(/USD|Read-Only Registry|Qwen|claude/i)
    expect(html).not.toContain('no model configured')

    vi.stubEnv('AI_GATEWAY_API_KEY', '')
    expect(await render()).toContain('no model configured')
  })
})
