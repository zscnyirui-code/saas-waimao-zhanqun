// D2-02 (D2-ZH-GROUPED-QTY-REGRESSION):
// 独立锁定中文紧贴分组数量与无分组数量时的询盘摘要提取：
// - "请报价1,200件" 完整保留 "1,200件"（不截尾为 "200"）；
// - 同句接 "，另需 30 套" 按出现顺序去重保留 ["1,200件", "30 套"]；
// - "请报价1200件" 保留 "1200件"，且型号 "HB200X" 不混入数量；
// - 保留 #1124 外语分组数词与 #921 单品明填回退契约，不猜单位、不换算、不改原文/明填量/未首响状态。
import type { TenantContext } from '@platform/core'
import { describe, expect, it, vi } from 'vitest'
import { createCrmInquiriesService, createNotificationsAndCrmProHub } from '../src/index.ts'
import { getRegisteredCrmServiceStore, type MutableInquiry } from '../src/store.ts'

const TENANT_ID = 'tenant-zh-grouped-qty'
const SALES_CTX: TenantContext = {
  tenantId: TENANT_ID,
  userId: 'sales-zh-1',
  membershipId: 'mem-sales-zh-1',
  role: 'SALES',
  grants: [],
  trustLevel: 'T1',
  locale: 'zh-CN',
  timeZone: 'UTC',
  requestId: 'req-d2-zh-grouped-qty',
  ip: null,
  country: 'CN',
}

function createSummaryReader(fields: Partial<MutableInquiry>) {
  const offline = vi.fn((): never => {
    throw new Error('摘要只读测试不得触发外联、发信或钱包变更')
  })
  const audit = { record: vi.fn(async () => {}) }
  const deps = { audit, walletForTenant: offline, factsForTenant: offline }
  const crm = createCrmInquiriesService({
    ...deps,
    get mail(): never {
      return offline()
    },
  })
  const store = getRegisteredCrmServiceStore(crm)
  if (!store) throw new Error('missing crm store')
  const row: MutableInquiry = {
    id: 'inq-zh-qty-1',
    tenantId: TENANT_ID,
    contactId: 'contact-zh-1',
    status: 'NEW',
    intentTier: 'HIGH_INTENT',
    intentReasons: [],
    spamScore: 0,
    quarantinedAsSpam: false,
    syntheticProbe: false,
    assignedToUserId: SALES_CTX.userId,
    buyerName: '张工',
    buyerEmail: 'buyer-zh@example.test',
    buyerPhone: null,
    inferredCompanyDomain: null,
    buyerCountry: 'CN',
    productIds: ['HB200X'],
    mergedSubmissionCount: 1,
    message: '请报价1,200件',
    sourceSocialPostId: null,
    createdAtIso: '2026-12-14T12:00:00.000Z',
    firstRespondedAtIso: null,
    ...fields,
  }
  store.inquiriesById.set(row.id, row)
  const snapshotBefore = structuredClone(store.inquiriesById)

  const hub = createNotificationsAndCrmProHub({
    ...deps,
    crm,
    get mail(): never {
      return offline()
    },
    channelSender: offline,
    outboundWebhookSender: offline,
    resolveWebhookHostIps: offline,
  })

  return () => {
    const result = hub.summarizeAndDetectInquiryLanguage(SALES_CTX, row.id)
    expect(store.inquiriesById).toStrictEqual(snapshotBefore)
    expect(audit.record).not.toHaveBeenCalled()
    expect(offline).not.toHaveBeenCalled()
    return result
  }
}

describe('D2-ZH-GROUPED-QTY-REGRESSION 中文紧贴分组数量与模型号边界独立验收', () => {
  it('中文紧贴分组数量“请报价1,200件”完整保留 1,200件，不再截尾为 200', () => {
    const read = createSummaryReader({ message: '请报价1,200件' })
    const summary = read()
    expect(summary.detectedLocale).toBe('zh-CN')
    expect(summary.mentionedQuantities).toStrictEqual(['1,200件'])
  })

  it('同句接“，另需 30 套”按出现顺序去重保留全部数量词，且重复项只留一次', () => {
    const read = createSummaryReader({ message: '请报价1,200件，另需 30 套，后续再补1,200件。' })
    const summary = read()
    expect(summary.detectedLocale).toBe('zh-CN')
    expect(summary.mentionedQuantities).toStrictEqual(['1,200件', '30 套'])
  })

  it('中文紧贴无分组数量“请报价1200件”保留单位，且型号 HB200X 与紧贴拉丁前缀不混入数量', () => {
    const readWithQty = createSummaryReader({ message: '型号 HB200X，请报价1200件，谢谢。' })
    expect(readWithQty().mentionedQuantities).toStrictEqual(['1200件'])

    const readModelOnly = createSummaryReader({ message: '请提供型号 HB200X 的规格书与交期。' })
    expect(readModelOnly().mentionedQuantities).toStrictEqual([])
  })

  it('保留 #1124 外语分组数词与 #921 单品明填回退契约，不猜单位、不换算且不覆盖明填量', () => {
    const deRead = createSummaryReader({
      message: 'Guten Tag, bitte Angebot für 1.200 Stück und 1\u202F500 pcs.',
      requestedQuantity: 900,
    })
    expect(deRead()).toMatchObject({
      detectedLocale: 'de',
      mentionedQuantities: ['1.200 Stück', '1\u202F500 pcs'],
    })

    const fallbackRead = createSummaryReader({
      message: '请提供型号 HB200X 的2026年目录报价。',
      productIds: ['HB200X'],
      mergedSubmissionCount: 1,
      requestedQuantity: 600,
    })
    expect(fallbackRead().mentionedQuantities).toStrictEqual(['600'])
  })
})
