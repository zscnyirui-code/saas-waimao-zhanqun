// @vitest-environment happy-dom
// Wave 4 Track-1 P1 ADM-INQ-QUARANTINE-SOURCE-GUARD 独立验收测试（J2-03）：
// 1. GET /api/merchant/inquiries?box=quarantine：未实现独立隔离箱查询前诚实返回 501，严禁透传普通收件箱 listMerchantInboxInquiries；
//    普通 GET /api/merchant/inquiries（无 box=quarantine）保持原有返回不受影响；
// 2. parseQuarantineListPayload 与 InquiryRulesWorkbench（zh-CN / en）：
//    - 普通收件箱载荷（status: 'NEW' / box: 'inbox'）与无隔离来源依据的通用 items 一律返回 { ok: false, reason: 'unverified_source' }，
//      界面进入 data-section-state="not_connected"（[data-honest-state="not-connected"]），KPI 计数显示 '—'，零普通询盘行渲染；
//    - 明确空隔离载荷（{ box: 'quarantine', items: [] } 或无冲突 { items: [] }）进入 data-section-state="empty"，KPI 计数显示 '0'；
//    - 权威隔离回执（box: 'quarantine' / quarantineConfirmed: true / 显式隔离项）正常展示并计入 KPI；
//    - 缺失风险分（riskScore / spamScore 未提供或为 null）时 riskScore 为 null、riskTier 为 'UNKNOWN'，显示“风险分未知 / Unknown risk score”，严禁伪造默认 75。

import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET as getMerchantInquiriesRoute } from '../src/app/api/merchant/inquiries/route'
import {
  INQUIRY_RULES_ENDPOINT,
  normalizeQuarantineInquiry,
  parseQuarantineListPayload,
  QUARANTINE_INQUIRIES_ENDPOINT,
  SUPPRESSIONS_ENDPOINT,
} from '../src/app/inquiries/rules/inquiry-rules-model'
import { InquiryRulesWorkbench } from '../src/app/inquiries/rules/inquiry-rules-workbench'

const { requireApiSessionMock, getDbMock, listMerchantInboxMock } = vi.hoisted(() => ({
  requireApiSessionMock: vi.fn(),
  getDbMock: vi.fn(),
  listMerchantInboxMock: vi.fn(),
}))

vi.mock('@/server/api-http', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/api-http')>()
  return {
    ...actual,
    requireApiSession: requireApiSessionMock,
  }
})
vi.mock('@/server/db', () => ({ getDb: getDbMock }))
vi.mock('@/server/merchant-inquiries-workbench', () => ({
  listMerchantInboxInquiries: listMerchantInboxMock,
}))

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  requireApiSessionMock.mockReset().mockResolvedValue({
    tenantId: 'd2000000-0000-4000-8000-000000000001',
    userId: 'd2000000-1111-4000-8000-000000000001',
  })
  getDbMock.mockReset().mockResolvedValue({})
  listMerchantInboxMock.mockReset().mockResolvedValue({
    items: [
      {
        id: 'd2000000-2222-4000-8000-000000000099',
        buyerName: 'Normal Buyer',
        buyerCompany: 'Normal Trading Ltd.',
        buyerCountry: 'DE',
        buyerEmail: 'buyer@normal.example',
        channel: 'WEB_FORM',
        status: 'NEW',
        messagePreview: 'Standard RFQ for 200 LED panels',
      },
    ],
  })
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

async function mountAndFlush(node: ReactNode): Promise<void> {
  await act(async () => {
    root.render(node)
  })
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

function stubRulesFetch(quarantineResponseFactory: () => Response): ReturnType<typeof vi.fn<typeof fetch>> {
  const fetchMock = vi.fn<typeof fetch>(async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    if (url.includes(QUARANTINE_INQUIRIES_ENDPOINT)) {
      return quarantineResponseFactory()
    }
    if (url.includes(INQUIRY_RULES_ENDPOINT) || url.includes(SUPPRESSIONS_ENDPOINT)) {
      return new Response(JSON.stringify({ code: 'not_implemented' }), {
        status: 501,
        headers: { 'content-type': 'application/json' },
      })
    }
    return new Response(JSON.stringify({ code: 'not_found' }), { status: 404 })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

describe('ADM-INQ-QUARANTINE-SOURCE-GUARD · 询盘隔离箱权威来源门禁、禁止误显普通询盘与未知风险分诚实展示验收', () => {
  it('1. GET /api/merchant/inquiries?box=quarantine 返回 501 且不调普通收件箱，无 box=quarantine 时保留原普通收件箱行为', async () => {
    const qRes = await getMerchantInquiriesRoute(new Request('https://merchant.example.test/api/merchant/inquiries?box=quarantine'))
    expect(qRes.status).toBe(501)
    expect(listMerchantInboxMock).not.toHaveBeenCalled()

    const normalRes = await getMerchantInquiriesRoute(new Request('https://merchant.example.test/api/merchant/inquiries'))
    expect(normalRes.status).toBe(200)
    expect(listMerchantInboxMock).toHaveBeenCalledTimes(1)
    const normalJson = (await normalRes.json()) as { items: Array<{ buyerName: string }> }
    expect(normalJson.items[0]?.buyerName).toBe('Normal Buyer')
  })

  it('2. parseQuarantineListPayload 拒绝普通收件箱与无隔离来源的通用 items，放行明确空隔离结果与权威隔离载荷且不伪造 75 风险分', () => {
    const normalInboxPayload = {
      items: [
        {
          id: 'd2000000-2222-4000-8000-000000000001',
          buyerName: 'Ordinary Buyer',
          buyerCountry: 'US',
          status: 'NEW',
          channel: 'WEB_FORM',
          messagePreview: 'Hello, need catalogue',
        },
      ],
    }
    expect(parseQuarantineListPayload(normalInboxPayload)).toEqual({
      ok: false,
      reason: 'unverified_source',
    })

    expect(
      parseQuarantineListPayload({
        box: 'inbox',
        items: [],
      }),
    ).toEqual({
      ok: false,
      reason: 'unverified_source',
    })

    expect(
      parseQuarantineListPayload({
        items: [{ id: 'generic-1', buyerName: 'Unknown Source Item', buyerEmail: 'x@example.test' }],
      }),
    ).toEqual({
      ok: false,
      reason: 'unverified_source',
    })

    // 明确空隔离结果
    expect(parseQuarantineListPayload({ box: 'quarantine', items: [] })).toEqual({ ok: true, items: [] })
    expect(parseQuarantineListPayload({ items: [] })).toEqual({ ok: true, items: [] })

    // 权威隔离项缺失风险分：riskScore 必须为 null，riskTier 为 'UNKNOWN'，绝不捏造 75
    const missingScoreNorm = normalizeQuarantineInquiry({
      id: 'qrn-no-score-1',
      box: 'quarantine',
      buyerName: 'Suspicious Bot',
      hitReasonCode: 'HONEYPOT_TRIGGERED',
      receivedAtIso: '2026-12-19T08:00:00.000Z',
    })
    expect(missingScoreNorm).not.toBeNull()
    expect(missingScoreNorm?.riskScore).toBeNull()
    expect(missingScoreNorm?.riskTier).toBe('UNKNOWN')
  })

  it('3. InquiryRulesWorkbench：收到普通收件箱/来源不明响应时显示未接通（计数 —、零普通记录泄露）；权威无分记录双语显示未知风险分', async () => {
    // 场景 A：后端误返回普通收件箱 items -> 隔离面板进入 not_connected，KPI 显示 '—'，绝不渲染普通买家名或默认 75 分
    stubRulesFetch(
      () =>
        new Response(
          JSON.stringify({
            items: [
              {
                id: 'd2000000-3333-4000-8000-000000000001',
                buyerName: 'Legit Buyer Anna',
                buyerCountry: 'SE',
                status: 'NEW',
                channel: 'WEB_FORM',
                messagePreview: 'Legit inquiry must never appear in quarantine',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    )

    await mountAndFlush(h(InquiryRulesWorkbench, { locale: 'zh-CN' }))
    const qPanelUnverified = container.querySelector('[data-panel="quarantine"]')
    expect(qPanelUnverified?.getAttribute('data-section-state')).toBe('not_connected')
    expect(qPanelUnverified?.querySelector('[data-honest-state="not-connected"]')).toBeTruthy()
    expect(container.textContent).not.toContain('Legit Buyer Anna')
    const firstKpiMetric = container.querySelector('.type-metric')
    expect(firstKpiMetric?.textContent?.trim()).toBe('—')

    // 场景 B：明确空隔离结果 -> empty，KPI 计数 '0'
    stubRulesFetch(
      () =>
        new Response(JSON.stringify({ box: 'quarantine', items: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    )
    await mountAndFlush(h(InquiryRulesWorkbench, { locale: 'en' }))
    expect(container.querySelector('[data-panel="quarantine"]')?.getAttribute('data-section-state')).toBe('empty')
    expect(container.querySelector('.type-metric')?.textContent?.trim()).toBe('0')

    // 场景 C：权威隔离回执但缺失 riskScore -> 正常展示 1 条记录，双语诚实显示未知风险分（绝不出现 75）
    const authoritativeNoScorePayload = {
      box: 'quarantine',
      quarantineConfirmed: true,
      items: [
        {
          id: 'd2000000-4444-4000-8000-000000000077',
          buyerName: 'Quarantined Flood Sender',
          buyerCountry: 'RU',
          hitReasonCode: 'LINK_FLOOD',
          riskScore: null,
          receivedAtIso: '2026-12-19T08:30:00.000Z',
        },
      ],
    }

    stubRulesFetch(
      () =>
        new Response(JSON.stringify(authoritativeNoScorePayload), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    )
    await mountAndFlush(h(InquiryRulesWorkbench, { locale: 'zh-CN', viewportMode: 'desktop' }))
    const zhPanel = container.querySelector('[data-panel="quarantine"]')
    expect(zhPanel?.getAttribute('data-section-state')).toBe('ready')
    expect(container.querySelector('.type-metric')?.textContent?.trim()).toBe('1')
    expect(zhPanel?.textContent).toContain('风险分未知')
    expect(zhPanel?.textContent).not.toContain('75')

    await mountAndFlush(h(InquiryRulesWorkbench, { locale: 'en', viewportMode: 'desktop' }))
    const enPanel = container.querySelector('[data-panel="quarantine"]')
    expect(enPanel?.getAttribute('data-section-state')).toBe('ready')
    expect(enPanel?.textContent).toContain('Unknown risk score')
    expect(enPanel?.textContent).not.toContain('75')
  })
})
