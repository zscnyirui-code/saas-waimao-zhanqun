// ADM-MKT（PR #73 补登）商户后台九大核心业务域接真实库总验收锁测：
// 覆盖 询盘 / 客户 / 报价 / 产品 / 事实 / 素材 / 营销 / 钱包 / 设置 九大业务域入口页、
// 同源 API 路由、会话/跨租户隔离、缺库失败关闭（fail-closed）与启动守卫契约。
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mockState = vi.hoisted(() => ({
  session: null as { tenantId: string; userId: string } | null,
  dbError: null as Error | null,
  asTenantImpl: null as ((ctx: unknown, fn: (tx: unknown) => Promise<unknown>) => Promise<unknown>) | null,
  listInboxInquiries: vi.fn(),
  listOwnDueDealFollowUps: vi.fn(),
  listQuotesAndPayments: vi.fn(),
  listProductsSnapshot: vi.fn(),
  listFactsSnapshot: vi.fn(),
  getAssetStorageUsage: vi.fn(),
  readPostMetricHistory: vi.fn(),
  readKybCaseStatus: vi.fn(),
  connectFromEnv: vi.fn(),
}))

vi.mock('@platform/core', async () => {
  const errors = await import('../../../packages/core/src/errors.ts')
  const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/
  return {
    ...errors,
    isoDateSchema: {
      refine: (pred: (val: string) => boolean) => ({
        safeParse: (val: unknown) => {
          if (typeof val === 'string' && ISO_DATE_RE.test(val) && pred(val)) {
            return { success: true as const, data: val }
          }
          return { success: false as const }
        },
      }),
    },
  }
})
vi.mock('@platform/migration-auditor/env-and-release', async () => import('../../../packages/migration-auditor/src/env-and-release.ts'))
vi.mock('next/headers', () => ({ headers: vi.fn(async () => new Headers()) }))

vi.mock('@/server/session', () => ({
  currentSession: vi.fn(async () => mockState.session),
  requireSession: vi.fn(async () => {
    if (!mockState.session) throw new Error('unauthenticated')
    return mockState.session
  }),
}))

vi.mock('@/server/db', () => ({
  getDb: vi.fn(async () => {
    if (mockState.dbError) throw mockState.dbError
    return {
      asTenant: vi.fn(async (ctx: unknown, fn: (tx: unknown) => Promise<unknown>) => {
        if (mockState.asTenantImpl) return mockState.asTenantImpl(ctx, fn)
        return fn({ query: vi.fn(async () => ({ rows: [] })) })
      }),
    }
  }),
}))

vi.mock('@/server/merchant-inquiries-workbench', () => ({
  listMerchantInboxInquiries: (...args: unknown[]) => mockState.listInboxInquiries(...args),
}))

vi.mock('@platform/db-repositories/own-deal-followup-due', () => ({
  listOwnDueDealFollowUpsInDb: (...args: unknown[]) => mockState.listOwnDueDealFollowUps(...args),
}))

vi.mock('@/server/merchant-quotes-payments', () => ({
  createQuoteDraftSchema: { safeParse: () => ({ success: false }) },
  createMerchantQuoteDraft: vi.fn(),
  listMerchantQuotesAndPayments: (...args: unknown[]) => mockState.listQuotesAndPayments(...args),
}))

vi.mock('@/server/merchant-catalog-ledger', () => ({
  createProductSchema: { safeParse: () => ({ success: false }) },
  createMerchantProduct: vi.fn(),
  listMerchantProductsSnapshot: (...args: unknown[]) => mockState.listProductsSnapshot(...args),
  createFactDraftSchema: { safeParse: () => ({ success: false }) },
  createMerchantDraftFact: vi.fn(),
  listMerchantFactsSnapshot: (...args: unknown[]) => mockState.listFactsSnapshot(...args),
}))

vi.mock('@platform/db-repositories/merchant-asset-storage-usage', () => ({
  getMerchantAssetStorageUsage: (...args: unknown[]) => mockState.getAssetStorageUsage(...args),
}))

vi.mock('@/server/post-metric-history', () => ({
  readPostMetricHistory: (...args: unknown[]) => mockState.readPostMetricHistory(...args),
}))

vi.mock('@/server/kyb-case-status', () => ({
  readKybCaseStatus: (...args: unknown[]) => mockState.readKybCaseStatus(...args),
}))

import { GET as getCrmDueFollowUps } from '@/app/api/crm/deals/due-followups/route'
import { GET as getAssetStorageUsage } from '@/app/api/merchant/assets/storage-usage/route'
import { GET as getMerchantFacts } from '@/app/api/merchant/facts/route'
import { GET as getMerchantInquiries } from '@/app/api/merchant/inquiries/route'
import { GET as getKybStatus } from '@/app/api/merchant/kyb/status/route'
import { GET as getMerchantProducts } from '@/app/api/merchant/products/route'
import { GET as getMerchantQuotes } from '@/app/api/merchant/quotes/route'
import { GET as getSocialPostMetricHistory } from '@/app/api/merchant/social-posts/[postId]/metric-history/route'
import { GET as getWalletSummary } from '@/app/api/wallet/summary/route'
import { runBootGuard } from '@/server/boot-guard'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_ROOT = path.resolve(THIS_DIR, '..')
const readAdminFile = (rel: string) => readFileSync(path.join(ADMIN_ROOT, rel), 'utf8')

const TENANT_A = '11111111-1111-4111-8111-111111111111'
const USER_A = '22222222-2222-4222-8222-222222222222'
const POST_ID = '33333333-3333-4333-8333-333333333333'
const LOCAL_DEV_TENANT = '00000000-0000-4000-8000-00000000a001'

const NINE_DOMAIN_PAGES = [
  { domain: 'inquiries', page: 'src/app/inquiries/page.tsx', marker: 'liveEnabled={true}' },
  { domain: 'customers', page: 'src/app/customers/page.tsx', marker: 'liveCrm={true}' },
  { domain: 'quotes', page: 'src/app/quotes/page.tsx', marker: 'listMerchantQuotesAndPayments' },
  { domain: 'products', page: 'src/app/products/page.tsx', marker: 'listMerchantProductsSnapshot' },
  { domain: 'facts', page: 'src/app/facts/page.tsx', marker: 'listMerchantFactsSnapshot' },
  { domain: 'assets', page: 'src/app/assets/page.tsx', marker: 'liveStorage={liveStorage}' },
  { domain: 'marketing', page: 'src/app/marketing/page.tsx', marker: 'OpsMarketingWorkbench' },
  { domain: 'wallet', page: 'src/app/wallet/page.tsx', marker: 'OpsWalletWorkbench' },
  { domain: 'settings', page: 'src/app/settings/page.tsx', marker: 'OpsSettingsWorkbench' },
] as const

const DOMAIN_API_CASES = [
  {
    domain: 'inquiries',
    invoke: () => getMerchantInquiries(new Request('http://localhost/api/merchant/inquiries')),
  },
  {
    domain: 'customers',
    invoke: () => getCrmDueFollowUps(new Request('http://localhost/api/crm/deals/due-followups?throughOn=2026-12-21')),
  },
  {
    domain: 'quotes',
    invoke: () => getMerchantQuotes(new Request('http://localhost/api/merchant/quotes')),
  },
  {
    domain: 'products',
    invoke: () => getMerchantProducts(new Request('http://localhost/api/merchant/products')),
  },
  {
    domain: 'facts',
    invoke: () => getMerchantFacts(new Request('http://localhost/api/merchant/facts')),
  },
  {
    domain: 'assets',
    invoke: () => getAssetStorageUsage(new Request('http://localhost/api/merchant/assets/storage-usage')),
  },
  {
    domain: 'marketing',
    invoke: () =>
      getSocialPostMetricHistory(new Request(`http://localhost/api/merchant/social-posts/${POST_ID}/metric-history`), {
        params: Promise.resolve({ postId: POST_ID }),
      }),
  },
  {
    domain: 'wallet',
    invoke: () => getWalletSummary(new Request('http://localhost/api/wallet/summary')),
  },
  {
    domain: 'settings',
    invoke: () => getKybStatus(new Request('http://localhost/api/merchant/kyb/status')),
  },
] as const

describe('ADM-MKT 九大业务域接真实库总验收', () => {
  const originalEnv = { ...process.env }

  beforeEach(() => {
    vi.clearAllMocks()
    mockState.session = null
    mockState.dbError = null
    mockState.asTenantImpl = null
  })

  afterEach(() => {
    process.env = { ...originalEnv }
  })

  it('九大业务域入口页全部存在、强制动态渲染且强制服务端鉴权', () => {
    for (const entry of NINE_DOMAIN_PAGES) {
      const src = readAdminFile(entry.page)
      expect(src, `${entry.domain} 缺少 force-dynamic`).toContain("export const dynamic = 'force-dynamic'")
      expect(src, `${entry.domain} 缺少 requireSession()`).toContain('requireSession()')
      expect(src, `${entry.domain} 缺少真库接线标记 ${entry.marker}`).toContain(entry.marker)
    }
  })

  it('数据库入口 src/server/db.ts 严格经由 connectFromEnv + DB_ENTRIES 失败关闭', () => {
    const dbSrc = readAdminFile('src/server/db.ts')
    expect(dbSrc).toContain('connectFromEnv({ entry: entry() })')
    expect(dbSrc).toContain('Object.hasOwn(DB_ENTRIES, v)')
    expect(dbSrc).toContain('globalForDb.__platformDb = undefined')
  })

  it('未登录请求在九大业务域 API 路由上统一返回 401 且带 private, no-store', async () => {
    for (const c of DOMAIN_API_CASES) {
      const res = await c.invoke()
      expect(res.status, `${c.domain} 未登录应返回 401`).toBe(401)
      expect(res.headers.get('cache-control'), `${c.domain} 缺少 private, no-store`).toBe('private, no-store')
    }
  })

  it('缺库/连库失败时九大业务域 API 路由失败关闭（返回 503），不伪造演示数据', async () => {
    mockState.session = { tenantId: TENANT_A, userId: USER_A }
    mockState.dbError = new Error('DATABASE_URL missing')

    for (const c of DOMAIN_API_CASES) {
      const res = await c.invoke()
      expect(res.status, `${c.domain} 缺库应失败关闭返回 503`).toBe(503)
      expect(res.headers.get('cache-control')).toBe('private, no-store')
    }
  })

  it('跨租户/非 ACTIVE 成员被 asTenant 拒绝时返回 403', async () => {
    mockState.session = { tenantId: TENANT_A, userId: USER_A }
    const memberError = new Error('该用户不是此租户的 ACTIVE 成员')
    mockState.listInboxInquiries.mockRejectedValue(memberError)
    mockState.listQuotesAndPayments.mockRejectedValue(memberError)
    mockState.listProductsSnapshot.mockRejectedValue(memberError)
    mockState.listFactsSnapshot.mockRejectedValue(memberError)
    mockState.readPostMetricHistory.mockRejectedValue(memberError)
    mockState.readKybCaseStatus.mockRejectedValue(memberError)
    mockState.asTenantImpl = async () => {
      throw memberError
    }

    for (const domain of ['inquiries', 'quotes', 'products', 'facts', 'marketing', 'wallet', 'settings'] as const) {
      const target = DOMAIN_API_CASES.find((item) => item.domain === domain)
      if (!target) throw new Error(`missing API case for ${domain}`)
      const res = await target.invoke()
      expect(res.status, `${domain} 非本租户成员应返回 403`).toBe(403)
    }
  })

  it('已登录请求下九大业务域 API 绑定真实仓储/事务且透传服务端会话', async () => {
    mockState.session = { tenantId: TENANT_A, userId: USER_A }
    mockState.listInboxInquiries.mockResolvedValue({ items: [] })
    mockState.listOwnDueDealFollowUps.mockResolvedValue([{ id: POST_ID, expectedNextFollowUpOn: '2026-12-20' }])
    mockState.listQuotesAndPayments.mockResolvedValue({ quotes: [], payments: [] })
    mockState.listProductsSnapshot.mockResolvedValue({ products: [], categories: [] })
    mockState.listFactsSnapshot.mockResolvedValue({ facts: [] })
    mockState.getAssetStorageUsage.mockResolvedValue({ assetBytes: '1024', renditionBytes: '256', totalBytes: '1280' })
    mockState.readPostMetricHistory.mockResolvedValue([])
    mockState.readKybCaseStatus.mockResolvedValue(null)
    mockState.asTenantImpl = async (_ctx, fn) =>
      fn({
        query: vi.fn(async (sql: string) => {
          if (sql.includes('FROM membership')) return { rows: [{ role: 'OWNER' }] }
          if (sql.includes('wallet_account') || sql.includes('FROM wallet')) return { rows: [] }
          return { rows: [{ count: '0' }] }
        }),
      })

    const inquiriesRes = await getMerchantInquiries(new Request('http://localhost/api/merchant/inquiries'))
    expect(inquiriesRes.status).toBe(200)
    expect(mockState.listInboxInquiries).toHaveBeenCalledWith(expect.anything(), mockState.session)

    const quarantineRes = await getMerchantInquiries(new Request('http://localhost/api/merchant/inquiries?box=quarantine'))
    expect(quarantineRes.status).toBe(501)

    const crmRes = await getCrmDueFollowUps(new Request('http://localhost/api/crm/deals/due-followups?throughOn=2026-12-21'))
    expect(crmRes.status).toBe(200)
    expect(mockState.listOwnDueDealFollowUps).toHaveBeenCalledWith(expect.anything(), TENANT_A, USER_A, '2026-12-21')

    const quotesRes = await getMerchantQuotes(new Request('http://localhost/api/merchant/quotes'))
    expect(quotesRes.status).toBe(200)
    expect(mockState.listQuotesAndPayments).toHaveBeenCalledWith(expect.anything(), mockState.session)

    const productsRes = await getMerchantProducts(new Request('http://localhost/api/merchant/products'))
    expect(productsRes.status).toBe(200)
    expect(mockState.listProductsSnapshot).toHaveBeenCalledWith(expect.anything(), mockState.session)

    const factsRes = await getMerchantFacts(new Request('http://localhost/api/merchant/facts'))
    expect(factsRes.status).toBe(200)
    expect(mockState.listFactsSnapshot).toHaveBeenCalledWith(expect.anything(), mockState.session, { subjectType: undefined, subjectId: undefined })

    const assetsRes = await getAssetStorageUsage(new Request('http://localhost/api/merchant/assets/storage-usage'))
    expect(assetsRes.status).toBe(200)
    expect(await assetsRes.json()).toEqual({ assetBytes: '1024', renditionBytes: '256', totalBytes: '1280' })

    const marketingRes = await getSocialPostMetricHistory(new Request(`http://localhost/api/merchant/social-posts/${POST_ID}/metric-history`), {
      params: Promise.resolve({ postId: POST_ID }),
    })
    expect(marketingRes.status).toBe(200)
    expect(mockState.readPostMetricHistory).toHaveBeenCalledWith(expect.anything(), mockState.session, POST_ID)

    const walletRes = await getWalletSummary(new Request('http://localhost/api/wallet/summary'))
    expect(walletRes.status).toBe(200)
    const walletBody = (await walletRes.json()) as { walletOpened: boolean; balanceMicros: unknown; availableMicros: unknown }
    expect(walletBody.walletOpened).toBe(false)
    expect(walletBody.balanceMicros).toBeNull()
    expect(walletBody.availableMicros).toBeNull()

    const settingsRes = await getKybStatus(new Request('http://localhost/api/merchant/kyb/status'))
    expect(settingsRes.status).toBe(200)
    expect(mockState.readKybCaseStatus).toHaveBeenCalledWith(expect.anything(), mockState.session)
  })

  it('生产档位启动守卫与本地演示会话守卫均失败关闭', async () => {
    const exit = vi.fn()
    const log = vi.fn()
    expect(() =>
      runBootGuard({
        nodeEnv: 'production',
        env: { APP_PROFILE: 'local', ADAPTER_MODE: 'fake' },
        runtime: 'nodejs',
        exit,
        log,
      }),
    ).toThrow()
    expect(exit).toHaveBeenCalledWith(1)

    process.env.APP_PROFILE = 'production'
    process.env.DATABASE_URL = 'postgresql://placeholder:placeholder@127.0.0.1:5432/app'
    expect(await isUnprovisionedLocalDemoSession({ tenantId: LOCAL_DEV_TENANT, userId: USER_A })).toBe(false)

    process.env.APP_PROFILE = 'local'
    process.env.DATABASE_URL = ''
    expect(await isUnprovisionedLocalDemoSession({ tenantId: LOCAL_DEV_TENANT, userId: USER_A })).toBe(false)
  })
})
