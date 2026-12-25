// OPS:/[section]：计量、模型网关、合规、可观测性、功能开关只显示库里有来源的数字。
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { OpsConsoleWorkbench } from '../src/components/ops-workbench'
import { loadOpsAppeals } from '../src/server/ops-appeals'
import { loadOpsLiveSectionData } from '../src/server/ops-workbench-loader'
import { OPS_SESSION_COOKIE, resolveOpsSessionSecret, signOpsSession } from '../src/server/staff-session'

const { jar, dbMock } = vi.hoisted(() => ({ jar: new Map<string, string>(), dbMock: vi.fn() }))
vi.mock('@/server/db', () => ({ getOpsDb: dbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }) }))

const admin = '0a300000-0000-4000-8000-000000000001'
let fx: TestDb
const page = async (section: 'metering' | 'model-gateway' | 'compliance' | 'observability' | 'feature-flags') =>
  renderToStaticMarkup(h(OpsConsoleWorkbench, { section, locale: 'en', liveData: await loadOpsLiveSectionData(section) }))

beforeAll(async () => {
  fx = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  dbMock.mockResolvedValue(createEntryDb(fx.appDriver, 'ops'))
  await createEntryDb(fx.appDriver, 'ops').asPlatform({ staffId: '00000000-0000-4000-8000-000000000000', reason: 'seed figures test' }, async (tx) => {
    await tx.query(`INSERT INTO user_account(id, email, display_name) VALUES ($1, 'admin@fig.example', 'Admin')`, [admin])
    await tx.query(`INSERT INTO staff_account(user_id, role) VALUES ($1, 'PLATFORM_ADMIN')`, [admin])
  })
  const now = Math.floor(Date.now() / 1000)
  const secret = resolveOpsSessionSecret({ APP_PROFILE: 'local' }) as string
  jar.set(
    OPS_SESSION_COOKIE,
    await signOpsSession({ staffId: admin, email: 'admin@fig.example', role: 'OPS_SUPER_ADMIN', mfaVerified: true, iat: now - 5, exp: now + 3600 }, secret),
  )
}, 180_000)
afterAll(async () => {
  await fx?.close()
})

describe('OPS:/[section] stored figures', () => {
  it('empty database: no invented drill, recovery, regression or retention values', async () => {
    const compliance = await page('compliance')
    expect(compliance).toContain('Not recorded')
    expect(compliance).not.toContain('>Verified<')
    const observability = await page('observability')
    expect(observability).not.toContain('WAL &gt; 7d')
    expect(observability).not.toContain('>OK<')
    expect(observability).toContain('Not recorded')
    expect(await page('model-gateway')).not.toContain('90/90')
    const metering = await page('metering')
    expect(metering).not.toContain('0.00%')
    expect(metering).toContain('No usage has been charged this month.')
    expect(await page('feature-flags')).toContain('lighting')
    expect(await loadOpsAppeals()).toEqual([])
  })

  it('shows the stored breach drill and incident count', async () => {
    await createEntryDb(fx.appDriver, 'ops').asPlatform({ staffId: admin, reason: 'seed incident' }, (tx) =>
      tx.query(`INSERT INTO breach_incident(title, discovered_at) VALUES ('Leaked export link', now() - interval '1 hour')`),
    )
    const figures = (await loadOpsLiveSectionData('compliance')).figures
    expect(figures?.compliance).toEqual({ openBreaches: 1, lastDrill: null })
  })
})
