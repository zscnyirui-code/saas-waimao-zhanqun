import type { DbRole } from '@platform/db'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from '../src/app/api/health/route'

const mockGetDb = vi.hoisted(() => vi.fn())

vi.mock('@/server/db', () => ({ getDb: mockGetDb }))

function mockProbe(roles: readonly DbRole[], identity: { login: string; role: DbRole }) {
  const query = vi.fn(async (_sql: string) => ({ rows: [identity], rowCount: 1 }))
  const transaction = (_context: { tenantId: string }, run: (tx: { query: typeof query }) => unknown) => run({ query })
  const asTenant = vi.fn(transaction)
  const asPublic = vi.fn(transaction)
  const asPlatform = vi.fn()
  mockGetDb.mockResolvedValue({ roles, asTenant, asPublic, asPlatform })
  return { query, asTenant, asPublic, asPlatform }
}

const probeContext = expect.objectContaining({ tenantId: expect.stringMatching(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i) })

beforeEach(() => {
  mockGetDb.mockReset()
  vi.stubEnv('APP_PROFILE', undefined)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('GET /api/health', () => {
  it('使用租户事务检查连接身份，返回数据库实际身份和配置的运行档位', async () => {
    vi.stubEnv('APP_PROFILE', 'staging')
    const roles = ['app_public', 'app_user'] as const
    const identity = { login: 'app_login_admin', role: 'app_user' } as const
    const { query, asTenant, asPublic, asPlatform } = mockProbe(roles, identity)

    const response = await GET()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true, db: 'ok', ...identity, roles, profile: 'staging' })
    expect(asTenant).toHaveBeenCalledExactlyOnceWith(probeContext, expect.any(Function))
    expect(asPublic).not.toHaveBeenCalled()
    expect(asPlatform).not.toHaveBeenCalled()
    expect(query).toHaveBeenCalledOnce()
    const [statement] = query.mock.calls[0] ?? []
    expect(statement).toMatch(/^\s*select\b/i)
    expect(statement).toMatch(/\bsession_user\b/i)
    expect(statement).toMatch(/\bcurrent_user\b/i)
  })

  it('只有买家角色时使用买家事务，未配置档位时返回 local', async () => {
    const roles = ['app_public'] as const
    const identity = { login: 'app_login_edge', role: 'app_public' } as const
    const { query, asTenant, asPublic, asPlatform } = mockProbe(roles, identity)

    const response = await GET()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true, db: 'ok', ...identity, roles, profile: 'local' })
    expect(asPublic).toHaveBeenCalledExactlyOnceWith(probeContext, expect.any(Function))
    expect(asTenant).not.toHaveBeenCalled()
    expect(asPlatform).not.toHaveBeenCalled()
    expect(query).toHaveBeenCalledOnce()
  })

  it('获取数据库连接失败时返回 503，响应不包含内部错误', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    mockGetDb.mockRejectedValue(new Error('内部连接诊断信息'))

    const response = await GET()

    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ ok: false, db: 'down' })
  })

  it('事务内查询失败时返回 503，响应不包含内部错误', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { query } = mockProbe(['app_user'], { login: 'app_login_admin', role: 'app_user' })
    query.mockRejectedValueOnce(new Error('内部查询诊断信息'))

    const response = await GET()

    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ ok: false, db: 'down' })
    expect(query).toHaveBeenCalledOnce()
  })
})
