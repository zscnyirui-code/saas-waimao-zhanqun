// What a sales member is told on pages the role may not read: the role, never a system that looks broken.

import { createElement as h, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn(), broken: false }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => 'zh-CN',
  getTranslations: async () => (key: string) => key,
  getRequestConfig: (factory: unknown) => factory,
}))
vi.mock('@/server/merchant-catalog-ledger', async (original) => {
  const real = await original<typeof import('@/server/merchant-catalog-ledger')>()
  return {
    ...real,
    listMerchantFactsSnapshot: (...args: Parameters<typeof real.listMerchantFactsSnapshot>) =>
      mocks.broken ? Promise.reject(new Error('database gone')) : real.listMerchantFactsSnapshot(...args),
  }
})

import FactsPage from '@/app/facts/page'
import { loadSettingsOverview } from '@/server/settings-overview'

describe('b49 pages a role may not read', () => {
  let tdb: TestDb
  const who: Record<string, { tenantId: string; userId: string }> = {}
  const one = (sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return String((await tx.query<{ id: string }>(sql, params)).rows[0]?.id)
    })

  beforeAll(async () => {
    tdb = await createTestDb()
    mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    const tenantId = await one(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ('b49', 'b49', 'b49', 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
    )
    for (const role of ['OWNER', 'SALES', 'VIEWER']) {
      const userId = await one('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`${role.toLowerCase()}@b49.test`])
      await one("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE') RETURNING id", [tenantId, userId, role])
      who[role] = { tenantId, userId }
    }
    vi.stubEnv('DATABASE_URL', 'postgres://b49.invalid/b49')
  }, 180_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  const facts = async (role: string) => {
    mocks.session.mockResolvedValue(who[role])
    const page = (await FactsPage({ searchParams: Promise.resolve({}) })) as ReactElement<{ children?: unknown }>
    // the shell itself is async; what it wraps is what is judged here
    const seen = new WeakSet<object>()
    return JSON.stringify(page, (_key, value) => {
      if (typeof value !== 'object' || value === null) return value
      if (seen.has(value)) return undefined
      seen.add(value)
      return value
    })
  }

  it('tells a sales member that the role cannot see the facts, and offers nothing', async () => {
    const html = await facts('SALES')
    expect(html).toContain('"data-role-gate":"facts"')
    expect(html).not.toContain('initialSnapshot')
  })

  it('says that reading failed when it failed, not that nothing is connected', async () => {
    expect(await facts('OWNER')).not.toContain('data-facts-read-failed')
    mocks.broken = true
    const html = await facts('OWNER')
    mocks.broken = false
    expect(html).toContain('data-facts-read-failed')
    expect(html).toContain('读取失败')
  })

  it('knows whether a member may read or edit the company profile', async () => {
    const db = await mocks.getDb()
    const of = async (role: string) => (await loadSettingsOverview(db, who[role] as never)).companyAccess
    expect([await of('OWNER'), await of('VIEWER'), await of('SALES')]).toEqual(['write', 'read', 'none'])
  })

  it('shows no dash and no edit button to a role without the right', async () => {
    const { NextIntlClientProvider } = await import('next-intl')
    const { MESSAGES } = await import('@platform/i18n')
    const { OpsSettingsWorkbench } = await import('@/components/desktop/ops-settings-workbench')
    const db = await mocks.getDb()
    const render = async (role: string) =>
      renderToStaticMarkup(
        h(
          NextIntlClientProvider,
          {
            locale: 'zh-CN',
            messages: MESSAGES['zh-CN'],
            timeZone: 'UTC',
          } as never,
          h(OpsSettingsWorkbench, { locale: 'zh-CN', title: '设置', overview: await loadSettingsOverview(db, who[role] as never) } as never),
        ),
      )
    const sales = await render('SALES')
    expect(sales).toContain('data-company-hidden')
    expect(sales).toContain('你的角色看不到')
    expect(sales).not.toContain('编辑资料')
    const viewer = await render('VIEWER')
    expect(viewer).not.toContain('编辑资料')
    expect(viewer).not.toContain('data-company-hidden')
    expect(await render('OWNER')).toContain('编辑资料')
  })
})

describe('b49 one form for money on merchant screens', () => {
  it('groups, keeps the currency decimals and puts the minus before the symbol', async () => {
    const { merchantMoney } = await import('@/lib/money')
    expect(merchantMoney('1250000', 'USD')).toBe('USD 12,500.00')
    expect(merchantMoney('1250000', 'JPY')).toBe('JPY 1,250,000')
    expect(merchantMoney('-187', 'CNY')).toBe('-CNY 1.87')
  })

  it('shows every stored digit of wallet money, so the lines add up to the balance', async () => {
    const { formatExactMicros } = await import('@/app/wallet/exact-amount')
    expect(formatExactMicros('500000000', 'zh-CN', 'CNY')).toBe('¥ 500.00')
    expect(formatExactMicros('-1872000', 'zh-CN', 'CNY')).toBe('-¥ 1.872')
    expect(formatExactMicros('498128000', 'zh-CN', 'CNY')).toBe('¥ 498.128')
    expect(formatExactMicros('-1872000', 'en', 'CNY')).toBe('-CNY 1.872')
  })
})
