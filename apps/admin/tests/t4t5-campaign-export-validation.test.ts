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
    expect(body.allowed).toEqual(['inquiries', 'products'])
  })

  it('allows valid products CSV export with safe filename', async () => {
    const res = await getGrowthExport(new Request('https://admin.residential-agent.com/api/r3r4/growth?export=products'))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="products-export.csv"')
    expect(await res.text()).toContain('sku,model_no,name_zh,slug,status')
  })
})
