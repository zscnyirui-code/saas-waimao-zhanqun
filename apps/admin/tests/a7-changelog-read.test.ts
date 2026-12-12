// A7-06 入口验收。沿用商户后台的真实本机会话和全量迁移数据库，仅替代 Next 的请求存储与数据库连接来源。
import { createTestDb, type TestDb } from '@platform/db/testing'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { completeEmailLogin, endSession, SESSION_COOKIE, startEmailLogin } from '../src/server/auth'

const context = vi.hoisted(() => ({
  cookies: new Map<string, string>(),
  headers: new Headers(),
  getDb: vi.fn(),
}))

vi.mock('@/server/db', () => ({ getDb: context.getDb }))
vi.mock('next/headers', () => ({
  headers: async () => context.headers,
  cookies: async () => ({
    get(name: string) {
      const value = context.cookies.get(name)
      return value === undefined ? undefined : { name, value }
    },
  }),
}))

let database: TestDb
let memberToken: string
let nonMemberToken: string

async function login(email: string) {
  const challenge = await startEmailLogin(email)
  const session = await completeEmailLogin(challenge.challengeId, challenge.devCode ?? '')
  if (!session) throw new Error('本机 OTP 未建立测试会话')
  return session
}

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('PLATFORM_DB_ONLY_RANGE', '')
  database = await createTestDb()
  const member = await login('a7-read@example.test')
  const outsider = await login('a7-nonmember@example.test')
  memberToken = member.token
  nonMemberToken = outsider.token
  await database.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
       VALUES ($1, 'a7-log', 'A7 test', '测试公司', 'VN', 'lighting', '1.0')`,
      [member.tenantId],
    )
    await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3), ($4, $5, $6)', [
      member.userId,
      member.email,
      'Reader',
      outsider.userId,
      outsider.email,
      'Nonmember',
    ])
    await tx.query("INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'VIEWER')", [member.tenantId, member.userId])
  })
}, 120_000)

afterAll(async () => {
  await endSession(memberToken)
  await endSession(nonMemberToken)
  await database?.close()
  vi.unstubAllEnvs()
})

beforeEach(async () => {
  context.getDb.mockReset().mockResolvedValue(database.db)
  await database.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query('DELETE FROM help_article')
  })
})

async function request({ token = memberToken, locale, language }: { token?: string | null; locale?: string; language?: string } = {}) {
  context.cookies.clear()
  context.headers = new Headers()
  if (token) context.cookies.set(SESSION_COOKIE, token)
  if (locale) context.cookies.set('locale', locale)
  if (language) context.headers.set('Accept-Language', language)
  context.headers.set('Cookie', Array.from(context.cookies, ([name, value]) => `${name}=${value}`).join('; '))
  const { GET }: { GET: (req: NextRequest) => Promise<Response> } = await import('../src/app/api/changelog/route')
  const response = await GET(new NextRequest('https://admin.example.test/api/changelog', { headers: context.headers }))
  const cacheDirectives = response.headers
    .get('Cache-Control')
    ?.toLowerCase()
    .split(',')
    .map((directive) => directive.trim())
  expect(cacheDirectives).toEqual(expect.arrayContaining(['private', 'no-store']))
  return response
}

async function seedArticles() {
  await database.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(`INSERT INTO help_article (slug, locale, kind, status, published_at, title, body_md) VALUES
      ('b-release', 'en', 'CHANGELOG', 'PUBLISHED', '2020-02-01 08:30:00+08', 'B', '**B**'),
      ('a-release', 'en', 'CHANGELOG', 'PUBLISHED', '2020-02-01 00:30:00+00', 'A', '**A**'),
      ('old', 'en', 'CHANGELOG', 'PUBLISHED', '2019-01-01 00:00:00+00', 'Old', '# Old'),
      ('guide', 'en', 'GUIDE', 'PUBLISHED', '2020-01-01 00:00:00+00', 'Guide', 'guide body'),
      ('draft', 'en', 'CHANGELOG', 'DRAFT', NULL, 'Draft', 'draft body'),
      ('archived', 'en', 'CHANGELOG', 'ARCHIVED', '2020-01-01 00:00:00+00', 'Archived', 'archived body'),
      ('scheduled', 'en', 'CHANGELOG', 'PUBLISHED', CURRENT_TIMESTAMP + interval '1 day', 'Scheduled', 'future body'),
      ('old', 'zh-CN', 'CHANGELOG', 'PUBLISHED', '2019-01-01 00:00:00+00', '旧版', '# 旧版'),
      ('vi-only', 'vi', 'CHANGELOG', 'PUBLISHED', '2019-01-01 00:00:00+00', 'Vi', 'Vi')`)
  })
}

describe('A7-06 商户 GET /api/changelog', () => {
  it('缺失或无效的会话返回 401，有效会话但不属于租户返回 403', async () => {
    await seedArticles()
    for (const [token, expectedStatus] of [
      [null, 401],
      ['invalid-token', 401],
      [nonMemberToken, 403],
    ] as const) {
      const response = await request({ token, language: 'en' })
      expect(response.status).toBe(expectedStatus)
      expect(await response.text()).not.toContain('a-release')
    }
  })

  it('按发布时间与 slug 返回选定语言的已发布更新，保留 Markdown 和 UTC 时间', async () => {
    await seedArticles()
    const response = await request({ locale: 'en', language: 'zh-CN' })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      locale: 'en',
      items: [
        { slug: 'a-release', title: 'A', bodyMd: '**A**', publishedAt: '2020-02-01T00:30:00.000Z' },
        { slug: 'b-release', title: 'B', bodyMd: '**B**', publishedAt: '2020-02-01T00:30:00.000Z' },
        { slug: 'old', title: 'Old', bodyMd: '# Old', publishedAt: '2019-01-01T00:00:00.000Z' },
      ],
    })
  })

  it('采用已启用的后台语言，未选择时使用浏览器偏好，无可用偏好时回退到简体中文', async () => {
    await seedArticles()
    const english = await request({ locale: 'vi', language: 'en-US' })
    expect(english.status).toBe(200)
    expect(await english.json()).toMatchObject({ locale: 'en', items: [{ slug: 'a-release' }, { slug: 'b-release' }, { slug: 'old' }] })
    const chinese = await request({ language: 'vi' })
    expect(chinese.status).toBe(200)
    expect(await chinese.json()).toEqual({
      locale: 'zh-CN',
      items: [{ slug: 'old', title: '旧版', bodyMd: '# 旧版', publishedAt: '2019-01-01T00:00:00.000Z' }],
    })
  })

  it('没有当前语言的更新时返回空列表，保留选定语言', async () => {
    const empty = await request({ locale: 'en' })
    expect(empty.status).toBe(200)
    expect(await empty.json()).toEqual({ locale: 'en', items: [] })
    await database.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`INSERT INTO help_article (slug, locale, kind, status, published_at, title, body_md)
                      VALUES ('only-en', 'en', 'CHANGELOG', 'PUBLISHED', CURRENT_TIMESTAMP, 'English only', 'English only')`)
    })
    const response = await request({ locale: 'zh-CN' })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ locale: 'zh-CN', items: [] })
  })

  it('只返回按发布时间排序的最近 50 条', async () => {
    await database.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`INSERT INTO help_article (slug, locale, kind, status, published_at, title, body_md)
        SELECT 'version-' || n, 'en', 'CHANGELOG', 'PUBLISHED', timestamptz '2018-01-01 00:00:00+00' + n * interval '1 day', 'Title', 'Body'
        FROM generate_series(1, 52) AS g(n)`)
    })
    const response = await request({ locale: 'en' })
    expect(response.status).toBe(200)
    const body = (await response.json()) as { items: { slug: string }[] }
    expect(body.items.map((item) => item.slug)).toEqual(Array.from({ length: 50 }, (_, index) => `version-${52 - index}`))
  })
})
