import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockCurrentSession = vi.fn()
const mockGetDb = vi.fn()

vi.mock('@/server/session', () => ({
  currentSession: () => mockCurrentSession(),
}))

vi.mock('@/server/db', () => ({
  getDb: () => mockGetDb(),
}))

import { POST as postMarketing } from '@/app/api/r3/marketing/route'
import { GET as getGrowthExport } from '@/app/api/r3r4/growth/route'

const SESSION = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  userId: '22222222-2222-4222-8222-222222222222',
}

function makeCampaignRequest(fields: Record<string, string>) {
  const form = new FormData()
  form.set('action', 'create_campaign')
  for (const [k, v] of Object.entries(fields)) form.set(k, v)
  return new Request('https://admin.residential-agent.com/api/r3/marketing', {
    method: 'POST',
    headers: { origin: 'https://admin.residential-agent.com' },
    body: form,
  })
}

describe('T4/T5 validation: campaign creation & growth CSV export allowlist', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockCurrentSession.mockResolvedValue(SESSION)
    mockGetDb.mockResolvedValue({
      asTenant: async (_ctx: unknown, fn: (tx: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }) => Promise<unknown>) =>
        fn({ query: async () => ({ rows: [] }) }),
    })
  })

  it('rejects missing campaignName with 400 invalid_campaign_name', async () => {
    const res = await postMarketing(makeCampaignRequest({ campaignName: ' ' }))
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe('invalid_campaign_name')
  })

  it('rejects inverted campaign date range with 400 invalid_date_range', async () => {
    const res = await postMarketing(
      makeCampaignRequest({
        campaignName: 'Q1 Industrial LED Push',
        channel: 'GOOGLE_ADS',
        budgetUsd: '500',
        startDate: '2026-06-01',
        endDate: '2026-05-01',
      }),
    )
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe('invalid_date_range')
  })

  it('rejects negative campaign budget with 400 invalid_budget', async () => {
    const res = await postMarketing(
      makeCampaignRequest({
        campaignName: 'Q1 Industrial LED Push',
        channel: 'GOOGLE_ADS',
        budgetUsd: '-50',
      }),
    )
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe('invalid_budget')
  })

  it('rejects unknown export dataset with 400 invalid_export_dataset (no silent fallback or header injection)', async () => {
    const res = await getGrowthExport(new Request('https://admin.residential-agent.com/api/r3r4/growth?export=../secrets'))
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.code).toBe('invalid_export_dataset')
    expect(body.allowed).toEqual(['inquiries', 'products', 'quotes', 'trade-show-leads'])
  })

  it('allows valid products CSV export with safe filename and neutralizes formula cells', async () => {
    mockGetDb.mockResolvedValueOnce({
      asTenant: async (_ctx: unknown, fn: (tx: { query: () => Promise<{ rows: unknown[] }> }) => Promise<unknown>) =>
        fn({
          query: async () => ({
            rows: [{ sku: '=CMD()', model_no: 'M-1', name_zh: '工业灯', slug: 'ind-led', status: 'PUBLISHED' }],
          }),
        }),
    })
    const res = await getGrowthExport(new Request('https://admin.residential-agent.com/api/r3r4/growth?export=products'))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="products-export.csv"')
    const text = await res.text()
    expect(text).toContain('sku,model_no,name_zh,slug,status')
    expect(text).toContain('"\'=CMD()"')
  })

  it('allows quotes and trade-show-leads CSV exports with safe filenames', async () => {
    const quotesRes = await getGrowthExport(new Request('https://admin.residential-agent.com/api/r3r4/growth?export=quotes'))
    expect(quotesRes.status).toBe(200)
    expect(quotesRes.headers.get('content-disposition')).toBe('attachment; filename="quotes-export.csv"')
    expect(await quotesRes.text()).toContain('quote_number,kind,status,currency,total_minor,incoterm,created_at')

    const leadsRes = await getGrowthExport(new Request('https://admin.residential-agent.com/api/r3r4/growth?export=trade-show-leads'))
    expect(leadsRes.status).toBe(200)
    expect(leadsRes.headers.get('content-disposition')).toBe('attachment; filename="trade-show-leads-export.csv"')
    expect(await leadsRes.text()).toContain('buyer_name,buyer_company,buyer_email,buyer_country,source_method,created_at')
  })

  it('rejects non-existent calendar date 2027-02-29 with 400 invalid_date_range and zero DB inserts', async () => {
    const querySpy = vi.fn(async () => ({ rows: [] }))
    mockGetDb.mockResolvedValueOnce({
      asTenant: async (_ctx: unknown, fn: (tx: { query: typeof querySpy }) => Promise<unknown>) => fn({ query: querySpy }),
    })
    const res = await postMarketing(
      makeCampaignRequest({
        campaignName: 'Leap Year Invalid Campaign',
        channel: 'GOOGLE_ADS',
        budgetUsd: '200',
        startDate: '2027-02-29',
        endDate: '2027-03-05',
      }),
    )
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe('invalid_date_range')
    expect(querySpy).not.toHaveBeenCalled()
  })

  it('persists valid startDate and endDate into marketing_campaign INSERT', async () => {
    const querySpy = vi.fn(async () => ({ rows: [] }))
    mockGetDb.mockResolvedValueOnce({
      asTenant: async (_ctx: unknown, fn: (tx: { query: typeof querySpy }) => Promise<unknown>) => fn({ query: querySpy }),
    })
    const res = await postMarketing(
      makeCampaignRequest({
        campaignName: 'Q2 Verified Schedule',
        channel: 'GOOGLE_ADS',
        budgetUsd: '350',
        startDate: '2027-04-01',
        endDate: '2027-04-30',
      }),
    )
    expect(res.status).toBe(303)
    expect(querySpy).toHaveBeenCalledTimes(1)
    const [sql, params] = querySpy.mock.calls[0] as unknown as [string, unknown[]]
    expect(sql).toContain('start_date, end_date')
    expect(params[8]).toBe('2027-04-01')
    expect(params[9]).toBe('2027-04-30')
  })
})
