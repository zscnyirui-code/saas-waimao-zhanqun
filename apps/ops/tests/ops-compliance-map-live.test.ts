// OPS:/compliance-map：只显示库里的记录；空库如实为空，不出现样例案件。

import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { LiveComplianceMap } from '../src/components/legal-compliance/live-compliance-map'
import { loadComplianceMap } from '../src/server/compliance-map'
import { OPS_SESSION_COOKIE, resolveOpsSessionSecret, signOpsSession } from '../src/server/staff-session'

const { jar, dbMock } = vi.hoisted(() => ({ jar: new Map<string, string>(), dbMock: vi.fn() }))
vi.mock('@/server/db', () => ({ getOpsDb: dbMock }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }) }))

const admin = '0a200000-0000-4000-8000-000000000001'
let fx: TestDb
const asOps = () => createEntryDb(fx.appDriver, 'ops')
const page = async () => renderToStaticMarkup(h(LiveComplianceMap, { locale: 'en', data: await loadComplianceMap() }))

beforeAll(async () => {
  fx = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  dbMock.mockResolvedValue(asOps())
  await asOps().asPlatform({ staffId: '00000000-0000-4000-8000-000000000000', reason: 'seed compliance map test' }, async (tx) => {
    await tx.query(`INSERT INTO user_account(id, email, display_name) VALUES ($1, 'admin@map.example', 'Admin')`, [admin])
    await tx.query(`INSERT INTO staff_account(user_id, role) VALUES ($1, 'PLATFORM_ADMIN')`, [admin])
  })
  const now = Math.floor(Date.now() / 1000)
  const secret = resolveOpsSessionSecret({ APP_PROFILE: 'local' }) as string
  jar.set(
    OPS_SESSION_COOKIE,
    await signOpsSession({ staffId: admin, email: 'admin@map.example', role: 'OPS_SUPER_ADMIN', mfaVerified: true, iat: now - 5, exp: now + 3600 }, secret),
  )
}, 180_000)
afterAll(async () => {
  await fx?.close()
})

describe('OPS:/compliance-map live records', () => {
  it('empty database shows empty states, then exactly the stored complaint', async () => {
    const empty = await page()
    expect(empty).toContain('No copyright or trademark complaints have been received.')
    expect(empty).toContain('No processing activity is registered yet.')
    expect(empty).not.toContain('Nordic Commercial Luminaire')

    await asOps().asPlatform({ staffId: admin, reason: 'seed complaint' }, (tx) =>
      tx.query(`INSERT INTO abuse_report(source, category, target_url, description) VALUES ('STAFF','TRADEMARK','https://a.example/brand','Brand copied')`),
    )
    const filled = await page()
    expect(filled).toContain('https://a.example/brand')
    expect(filled).not.toContain('No copyright or trademark complaints have been received.')
  })

  it('without a staff session it reports a read failure and no records', async () => {
    jar.clear()
    expect(await page()).toContain('could not be read')
  })
})
