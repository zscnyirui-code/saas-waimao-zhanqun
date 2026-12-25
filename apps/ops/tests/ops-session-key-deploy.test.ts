// 测试服的运营台经 infra/deploy/run-ops.mjs 启动：会话密钥由服务器自己的 secrets 派生，不设任何 OPS_* 也不退回开发密钥。
import { spawnSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { enrollOpsStaffFromCli, opsCliEnv } from '../../../packages/db-repositories/scripts/enroll-ops-staff-totp.ts'
import { authenticateOpsStaffWithTotpInDb, computeOpsStaffTotpCodeAt } from '../../../packages/db-repositories/src/ops-staff-auth-factor-repo.ts'
import { proxy } from '../src/proxy'
import { OPS_SESSION_COOKIE, resolveOpsSessionSecret, signOpsSession } from '../src/server/staff-session'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const fake = () => randomBytes(32).toString('base64url')
const secrets = { session_secret: fake(), pg_ops_password: fake() }
const STAFF = '7e100000-0000-4000-8000-000000000001'

let box: string
let tdb: TestDb

/** 在临时目录里跑真正的 run-ops.mjs，用假的 next 记下它交给应用的环境 */
function launch(contents: Record<string, string>, extra: Record<string, string> = {}) {
  writeFileSync(path.join(box, '.data/secrets.json'), JSON.stringify(contents))
  const run = spawnSync(process.execPath, [path.join(box, 'infra/deploy/run-ops.mjs')], {
    env: { PATH: process.env.PATH, APP_PROFILE: 'local', SITE_PASSWORD_FILE: path.join(box, 'none'), ...extra } as unknown as NodeJS.ProcessEnv,
    encoding: 'utf8',
  })
  const env = run.status === 0 ? (JSON.parse(readFileSync(path.join(box, 'apps/ops/env.json'), 'utf8')) as Record<string, string>) : null
  return { status: run.status, stderr: run.stderr, env }
}

beforeAll(() => {
  box = mkdtempSync(path.join(tmpdir(), 'run-ops-'))
  for (const dir of ['infra/deploy', 'tools/dev', '.data', 'apps/ops/.next', 'apps/ops/node_modules/next/dist/bin']) {
    mkdirSync(path.join(box, dir), { recursive: true })
  }
  for (const file of ['infra/deploy/run-ops.mjs', 'tools/dev/app-env.mjs']) copyFileSync(path.join(ROOT, file), path.join(box, file))
  writeFileSync(path.join(box, 'apps/ops/.next/BUILD_ID'), 'test')
  writeFileSync(path.join(box, 'apps/ops/node_modules/next/dist/bin/next'), "require('node:fs').writeFileSync('env.json', JSON.stringify(process.env))\n")
})

afterEach(() => vi.unstubAllEnvs())

afterAll(async () => {
  rmSync(box, { recursive: true, force: true })
  await tdb?.close()
})

describe('ops session key on the deployed server', () => {
  it('derives its own key, refuses a cookie signed with the development fallback, and accepts its own', async () => {
    const { env } = launch(secrets)
    const key = env?.OPS_SESSION_SECRET ?? ''
    expect(key.length).toBeGreaterThanOrEqual(32)
    expect(key).not.toBe(secrets.session_secret)
    expect(env?.NODE_ENV).toBe('production')
    expect(launch(secrets).env?.OPS_SESSION_SECRET).toBe(key)

    const fallback = resolveOpsSessionSecret({ APP_PROFILE: 'local' }) as string
    expect(resolveOpsSessionSecret(env ?? {})).toBe(key)
    expect(key).not.toBe(fallback)

    for (const name of ['NODE_ENV', 'APP_PROFILE', 'OPS_SESSION_SECRET']) vi.stubEnv(name, env?.[name] ?? '')
    const now = Math.floor(Date.now() / 1000)
    const visit = async (signingKey: string) => {
      const session = { staffId: randomUUID(), email: 'a@key.test', role: 'PLATFORM_ADMIN', mfaVerified: true, iat: now, exp: now + 600 } as const
      const cookie = await signOpsSession(session, signingKey)
      return (await proxy(new NextRequest('http://127.0.0.1:3300/tenants', { headers: { cookie: `${OPS_SESSION_COOKIE}=${cookie}` } }))).status
    }
    expect(await visit(fallback)).toBe(307)
    expect(await visit(key)).toBe(200)
  })

  it('lets an explicit key win and refuses to start without a usable one', () => {
    const own = fake()
    expect(launch(secrets, { OPS_SESSION_SECRET: own }).env?.OPS_SESSION_SECRET).toBe(own)
    for (const bad of [launch({ pg_ops_password: secrets.pg_ops_password }), launch({ ...secrets, session_secret: 'short' })]) {
      expect(bad.status).toBe(3)
      expect(bad.stderr).toContain('session_secret')
    }
    expect(launch(secrets, { OPS_SESSION_SECRET: 'short' }).status).toBe(3)
  })

  it('enrols with the command-line script and signs in under the run-ops environment with no OPS_* variables', async () => {
    const app = launch(secrets).env ?? {}
    const cli = await opsCliEnv({ APP_PROFILE: 'local' }, secrets)
    expect(cli.OPS_SESSION_SECRET).toBe(app.OPS_SESSION_SECRET)

    tdb = await createTestDb({ engine: 'pglite', cache: false })
    const db = createEntryDb(tdb.appDriver, 'ops')
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'admin@key.test', 'Admin')", [STAFF])
      await tx.query("INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')", [STAFF])
    })
    const lines: string[] = []
    expect(await enrollOpsStaffFromCli(db, ['admin@key.test'], (line) => lines.push(line), cli)).toBe(0)
    const setupKey = /Setup key: ([A-Z2-7]+)/.exec(lines.join('\n'))?.[1] ?? ''
    const outcome = await authenticateOpsStaffWithTotpInDb(db, {
      email: 'admin@key.test',
      totpCode: computeOpsStaffTotpCodeAt(setupKey),
      env: app,
    })
    expect(outcome).toMatchObject({ ok: true, factorSource: 'auth_factor' })
  }, 120_000)
})
