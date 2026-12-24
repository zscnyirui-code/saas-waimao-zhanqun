// OPS:/dev-status：服务看健康检查、设置看数据库、密钥只报有无。
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { probeServices, readPlatformSettings, readProcessSecrets } from '../src/server/ops-dev-status'

const STAFF = 'e6000000-0000-4000-8000-000000000001'

let fx: TestDb
const server = createServer((req, res) => {
  res.statusCode = req.url === '/broken' ? 503 : 200
  res.end(JSON.stringify({ ok: true }))
})

beforeAll(async () => {
  fx = await createTestDb({ files: loadMigrations() })
  await fx.admin.transaction(async (q) => {
    await q.query('SET LOCAL ROLE app_platform')
    await q.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1,'ops@example.test','Ops')`, [STAFF])
    await q.query(`INSERT INTO staff_account (user_id, role) VALUES ($1,'PLATFORM_ADMIN')`, [STAFF])
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
}, 120_000)

afterAll(async () => {
  server.close()
  await fx?.close()
})

describe('ops dev-status current state', () => {
  it('reads settings from the database and says what is not there', async () => {
    const rows = await readPlatformSettings(createEntryDb(fx.appDriver, 'ops'), STAFF)
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]))
    expect(byId.commission).toEqual({ id: 'commission', state: 'off', bps: 0 })
    expect(byId.priceList).toEqual({ id: 'priceList', state: 'not_configured' })
    expect(byId.automation).toEqual({ id: 'automation', state: 'noPause', count: 0 })
    expect(rows.filter((r) => r.state === 'unreadable')).toEqual([])
  })

  it('reports each service from its own health answer', async () => {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const states = await probeServices({
      ADMIN_HEALTH_URL: `${base}/ok`,
      OPS_HEALTH_URL: `${base}/broken`,
      STOREFRONT_HEALTH_URL: 'http://127.0.0.1:1/_api/health',
    })
    expect(states.map((s) => [s.id, s.state, s.httpStatus])).toEqual([
      ['www', 'not_configured', null],
      ['admin', 'ok', 200],
      ['ops', 'error', 503],
      ['storefront', 'unreachable', null],
    ])
  })

  it('never carries a key value', () => {
    const value = 'x'.repeat(24)
    const rows = readProcessSecrets({ APP_PROFILE: 'local', OPS_SESSION_SECRET: value })
    expect(rows.map((r) => r.state)).toEqual(['not_configured', 'configured', 'localDefault'])
    expect(JSON.stringify(rows)).not.toContain(value)
  })
})
