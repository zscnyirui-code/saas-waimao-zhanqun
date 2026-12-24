// OPS:/[section] & OPS-ALL-PAGES-LIVE-PG：连接真库时 model-gateway / metering / knowledge / observability / chargebacks 零「待接入 / Pending connection」占位并展示真实路由与调用量。
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import OpsSectionPage from '../src/app/[section]/page'
import { OpsConsoleWorkbench } from '../src/components/ops-workbench'
import { loadOpsLiveSectionData } from '../src/server/ops-workbench-loader'
import { OPS_SESSION_COOKIE, resolveOpsSessionSecret, signOpsSession } from '../src/server/staff-session'

const { jar, dbMock } = vi.hoisted(() => ({ jar: new Map<string, string>(), dbMock: vi.fn() }))
vi.mock('@/server/db', () => ({ getOpsDb: dbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }) }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => () => 'Skip to content' }))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

const ADMIN_ID = 'e7500000-0000-4000-8000-000000000001'
const TENANT_ID = 'a7500000-0000-4000-8000-000000000011'
const ENDPOINT_ID = 'c7500000-0000-4000-8000-000000000021'
let fx: TestDb

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  fx = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  dbMock.mockResolvedValue(createEntryDb(fx.appDriver, 'ops'))

  await createEntryDb(fx.appDriver, 'ops').asPlatform({ staffId: '00000000-0000-4000-8000-000000000000', reason: 'seed section test' }, async (tx) => {
    await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, 'admin@section.example', 'Section Admin')`, [ADMIN_ID])
    await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')`, [ADMIN_ID])
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'sec-alpha', 'Section Alpha Sdn Bhd', 'Section Alpha', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT_ID],
    )
    await tx.query(
      `INSERT INTO model_endpoint (id, key, provider, model, base_url, hosting, data_region, allows_personal_data, enabled)
       VALUES ($1, 'qwen-intl-sg', 'alibaba-intl', 'qwen-plus', 'https://dashscope-intl.example.test/v1', 'VENDOR', 'SG', true, true)`,
      [ENDPOINT_ID],
    )
    await tx.query(
      `INSERT INTO model_policy (task_key, data_level, primary_endpoint_id, max_output_tokens, timeout_ms, enabled)
       VALUES ('inquiry.summarize', 'PERSONAL', $1, 2048, 30000, true)`,
      [ENDPOINT_ID],
    )
    await tx.query(
      `INSERT INTO model_call (tenant_id, endpoint_id, task_key, data_level, prompt_version, input_tokens, output_tokens, cost_micros, status)
       VALUES ($1, $2, 'inquiry.summarize', 'PERSONAL', 'v1', 400, 150, 250000, 'OK')`,
      [TENANT_ID, ENDPOINT_ID],
    )
  })

  const now = Math.floor(Date.now() / 1000)
  const secret = resolveOpsSessionSecret({ APP_PROFILE: 'local' }) as string
  jar.set(
    OPS_SESSION_COOKIE,
    await signOpsSession(
      { staffId: ADMIN_ID, email: 'admin@section.example', role: 'OPS_SUPER_ADMIN', mfaVerified: true, iat: now - 5, exp: now + 3600 },
      secret,
    ),
  )
}, 180_000)

afterAll(async () => {
  await fx?.close()
  vi.unstubAllEnvs()
})

describe('OPS:/[section] zero pending placeholders when live DB connected', () => {
  it('renders stored model routes and zero Pending connection badges across model-gateway, metering, knowledge, observability, and feature-flags', async () => {
    for (const section of ['model-gateway', 'metering', 'knowledge', 'observability', 'feature-flags'] as const) {
      const liveData = await loadOpsLiveSectionData(section)
      expect(liveData.connected).toBe(true)
      const html = renderToStaticMarkup(h(OpsConsoleWorkbench, { section, locale: 'en', liveData }))
      expect(html, `${section} still contains Pending connection`).not.toContain('Pending connection')
    }

    const mgLive = await loadOpsLiveSectionData('model-gateway')
    const mgHtml = renderToStaticMarkup(h(OpsConsoleWorkbench, { section: 'model-gateway', locale: 'en', liveData: mgLive }))
    expect(mgHtml).toContain('qwen-intl-sg')
    expect(mgHtml).toContain('inquiry.summarize')
    expect(mgHtml).toContain('$0.25')
  })

  it('passes signed-in staffStatusLabel to extended sections and links /chargebacks to /chargeback-cases without Pending API connection', async () => {
    const cbHtml = renderToStaticMarkup(await OpsSectionPage({ params: Promise.resolve({ section: 'chargebacks' }) }))
    expect(cbHtml).toContain('data-ops-extended-section="chargebacks"')
    expect(cbHtml).toContain('admin@section.example · OPS_SUPER_ADMIN')
    expect(cbHtml).not.toContain('Staff sign-in pending connection')
    expect(cbHtml).not.toContain('Pending API connection')
    expect(cbHtml).toContain('href="/chargeback-cases"')
    expect(cbHtml).toContain('href="/"')
  })
})
