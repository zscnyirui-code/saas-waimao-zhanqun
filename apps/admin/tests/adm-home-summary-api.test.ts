import { AppError } from '@platform/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const TENANT_A = '11111111-1111-4111-8111-111111111111'
const USER_A = '22222222-2222-4222-8222-222222222222'
const SPOOFED_TENANT = '99999999-9999-4999-8999-999999999999'
const SPOOFED_USER = '88888888-8888-4888-8888-888888888888'
const RAW_INQUIRY_UUID = '33333333-3333-4333-8333-333333333333'
const RAW_DEAL_UUID = '44444444-4444-4444-8444-444444444444'
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const mockCurrentSession = vi.fn()
const mockGetDb = vi.fn()
const mockListInquiries = vi.fn()
const mockListFacts = vi.fn()
const mockListReleases = vi.fn()
const mockListDueDeals = vi.fn()

vi.mock('@/server/session', () => ({
  currentSession: () => mockCurrentSession(),
}))

vi.mock('@/server/db', () => ({
  getDb: () => mockGetDb(),
}))

vi.mock('@/server/merchant-inquiries-workbench', () => ({
  listMerchantInboxInquiries: (...args: unknown[]) => mockListInquiries(...args),
}))

vi.mock('@/server/merchant-catalog-ledger', () => ({
  listMerchantFactsSnapshot: (...args: unknown[]) => mockListFacts(...args),
}))

vi.mock('@platform/db-repositories/site-domain-rollback', () => ({
  listSiteReleasesForRollbackFromDb: (...args: unknown[]) => mockListReleases(...args),
}))

vi.mock('@platform/db-repositories/own-deal-followup-due', () => ({
  listOwnDueDealFollowUpsInDb: (...args: unknown[]) => mockListDueDeals(...args),
}))

import { GET } from '../src/app/api/merchant/home/summary/route'
import { resolveSummaryFromHttp } from '../src/app/dashboard-summary/home-summary-model'

const FAKE_DB = { __fake: true }

describe('GET /api/merchant/home/summary (ADM-HOME-SUMMARY-API)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockCurrentSession.mockResolvedValue({ tenantId: TENANT_A, userId: USER_A })
    mockGetDb.mockResolvedValue(FAKE_DB)
    mockListInquiries.mockResolvedValue({ items: [] })
    mockListFacts.mockResolvedValue({ utcToday: '2026-12-19', counts: { pending: 0, confirmed: 0, expired: 0, rejected: 0 }, items: [] })
    mockListReleases.mockResolvedValue({ releases: [] })
    mockListDueDeals.mockResolvedValue([])
  })

  it('未登录时 fail-closed 返回 401 且附带 private, no-store', async () => {
    mockCurrentSession.mockResolvedValue(null)
    const req = new Request('https://admin.example.test/api/merchant/home/summary')
    const res = await GET(req)

    expect(res.status).toBe(401)
    expect(res.headers.get('cache-control')).toBe('private, no-store')
    const body = await res.json()
    expect(body).toEqual({ code: 'unauthenticated', error: 'unauthenticated' })
    expect(resolveSummaryFromHttp(res.status, body).overallStatus).toBe('unauthenticated')
    expect(mockGetDb).not.toHaveBeenCalled()
    expect(mockListInquiries).not.toHaveBeenCalled()
  })

  it('严格使用会话 tenantId/userId，忽略客户端伪造查询参数', async () => {
    const req = new Request(`https://admin.example.test/api/merchant/home/summary?tenantId=${SPOOFED_TENANT}&userId=${SPOOFED_USER}`)
    const res = await GET(req)

    expect(res.status).toBe(200)
    expect(mockListInquiries).toHaveBeenCalledWith(FAKE_DB, { tenantId: TENANT_A, userId: USER_A })
    expect(mockListFacts).toHaveBeenCalledWith(FAKE_DB, { tenantId: TENANT_A, userId: USER_A })
    expect(mockListReleases).toHaveBeenCalledWith(FAKE_DB, { tenantId: TENANT_A, userId: USER_A })
    expect(mockListDueDeals).toHaveBeenCalledTimes(1)
    const dueArgs = mockListDueDeals.mock.calls[0]
    expect(dueArgs?.[0]).toBe(FAKE_DB)
    expect(dueArgs?.[1]).toBe(TENANT_A)
    expect(dueArgs?.[2]).toBe(USER_A)
    expect(dueArgs?.[3]).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('正常返回与 home-summary-model 契约 100% 对齐的数据，未接入模块严格为 null 且不含 raw UUID', async () => {
    const nowMs = Date.now()
    const twoDaysAgo = new Date(nowMs - 2 * 24 * 3600 * 1000).toISOString()
    const tenDaysAgo = new Date(nowMs - 10 * 24 * 3600 * 1000).toISOString()

    mockListInquiries.mockResolvedValue({
      items: [
        { id: RAW_INQUIRY_UUID, status: 'NEW', receivedAtIso: twoDaysAgo },
        { id: '55555555-5555-4555-8555-555555555555', status: 'IN_PROGRESS', receivedAtIso: twoDaysAgo },
        { id: '66666666-6666-4666-8666-666666666666', status: 'NEW', receivedAtIso: tenDaysAgo },
      ],
    })
    mockListFacts.mockResolvedValue({
      utcToday: '2026-12-19',
      counts: { pending: 4, confirmed: 12, expired: 1, rejected: 0 },
      items: [],
    })
    mockListReleases.mockResolvedValue({
      releases: [
        { id: '77777777-7777-4777-8777-777777777777', status: 'LIVE', qaStatus: 'PASS' },
        { id: '77777777-7777-4777-8777-777777777778', status: 'QA_FAILED', qaStatus: 'FAIL' },
        { id: '77777777-7777-4777-8777-777777777779', status: 'DRAFT', qaStatus: 'FAILED' },
      ],
    })
    mockListDueDeals.mockResolvedValue([
      { id: RAW_DEAL_UUID, expectedNextFollowUpOn: '2026-12-18' },
      { id: '44444444-4444-4444-8444-444444444445', expectedNextFollowUpOn: '2026-12-19' },
    ])

    const req = new Request('https://admin.example.test/api/merchant/home/summary')
    const res = await GET(req)

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('private, no-store')
    const rawText = await res.text()
    expect(UUID_RE.test(rawText)).toBe(false)

    const body = JSON.parse(rawText)
    expect(body.todos).toEqual({
      unrepliedInquiries: 2,
      factsToConfirm: 4,
      postsToConfirm: null,
      qaFailures: 2,
      expiring: 2,
    })
    expect(body.stats).toEqual({
      inquiriesTotal: 2,
      conversionRate: null,
      quotesSent: null,
      uniqueVisitors: null,
    })
    expect(typeof body.updatedAt).toBe('string')
    expect(Number.isFinite(Date.parse(body.updatedAt))).toBe(true)

    const snapshot = resolveSummaryFromHttp(res.status, body)
    expect(snapshot.overallStatus).toBe('ready')
    expect(snapshot.todos.unrepliedInquiries).toMatchObject({ status: 'ready', count: 2 })
    expect(snapshot.todos.factsToConfirm).toMatchObject({ status: 'ready', count: 4 })
    expect(snapshot.todos.postsToConfirm).toMatchObject({ status: 'unconnected', count: null })
    expect(snapshot.todos.qaFailures).toMatchObject({ status: 'ready', count: 2 })
    expect(snapshot.todos.expiring).toMatchObject({ status: 'ready', count: 2 })
    expect(snapshot.stats.inquiriesTotal).toMatchObject({ status: 'ready', value: 2 })
    expect(snapshot.stats.conversionRate).toMatchObject({ status: 'unconnected', value: null })
    expect(snapshot.stats.quotesSent).toMatchObject({ status: 'unconnected', value: null })
    expect(snapshot.stats.uniqueVisitors).toMatchObject({ status: 'unconnected', value: null })
  })

  it('空数据时已接入模块返回真实 0，未接入模块保持 null', async () => {
    const res = await GET(new Request('https://admin.example.test/api/merchant/home/summary'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.todos).toEqual({
      unrepliedInquiries: 0,
      factsToConfirm: 0,
      postsToConfirm: null,
      qaFailures: 0,
      expiring: 0,
    })
    expect(body.stats).toEqual({
      inquiriesTotal: 0,
      conversionRate: null,
      quotesSent: null,
      uniqueVisitors: null,
    })
  })

  it('单个模块无权限时安全降级为 null；单个模块异常时降级为 null 并记录安全短码（无 raw UUID）', async () => {
    mockListFacts.mockRejectedValue(new AppError('forbidden', `denied for ${TENANT_A}`))
    mockListReleases.mockRejectedValue(new Error(`db boom for ${TENANT_A}`))

    const res = await GET(new Request('https://admin.example.test/api/merchant/home/summary'))
    expect(res.status).toBe(200)
    const rawText = await res.text()
    expect(UUID_RE.test(rawText)).toBe(false)

    const body = JSON.parse(rawText)
    expect(body.todos.factsToConfirm).toBeNull()
    expect(body.todos.qaFailures).toBeNull()
    expect(body.errors?.factsToConfirm).toBeUndefined()
    expect(body.errors?.qaFailures).toEqual({ status: 'error', referenceCode: 'ERR-QAF' })

    const snapshot = resolveSummaryFromHttp(res.status, body)
    expect(snapshot.overallStatus).toBe('degraded')
    expect(snapshot.todos.factsToConfirm.status).toBe('unconnected')
    expect(snapshot.todos.qaFailures).toMatchObject({ status: 'error', count: null, errorRef: 'ERR-QAF' })
  })

  it('数据库连接不可用时返回 503 external_unavailable', async () => {
    mockGetDb.mockRejectedValue(new Error('db down'))
    const res = await GET(new Request('https://admin.example.test/api/merchant/home/summary'))
    expect(res.status).toBe(503)
    expect(res.headers.get('cache-control')).toBe('private, no-store')
    const body = await res.json()
    expect(body).toEqual({ code: 'external_unavailable', error: 'external_unavailable' })
  })
})
